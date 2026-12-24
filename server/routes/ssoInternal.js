/**
 * 内部接口：统一账号服务 C 调用，用于账号同步、会话失效、对账与角色清单。
 *
 * 鉴权：请求头 `X-Internal-Token` 必须等于环境变量 `INTERNAL_TOKEN`。
 * 未配置密钥时一律返回 503，避免「忘记配置」变成「临时开放」。
 *
 * 边界：这些接口是统一登录后**唯一**可以写 A 的 users 表的入口（另一个是
 * A 自己的角色修改，走 A13 回传 C）。业务写接口在 A10 下线后不再改账号。
 *
 * 字段命名对齐 C 的推送载荷（下划线风格），不在这里做 camelCase 转换——
 * 转换层会多一个出错点，且两端调试时必须来回对照两套命名。
 */

import {
  findUserById,
  findUserByUsername,
  resolveSessionVersion,
} from '../users.js'
import { getDb } from '../db.js'
import { resolveInternalToken } from '../config.js'
import { ROLES, ROLE_LABELS } from '../../src/domain/auth/permissions.js'

/**
 * 新建账号默认角色。A 的既有实现（createUser）也是 viewer，
 * 此处独立定义而不改共享文件，避免为「一个默认值」在 permissions.js
 * 增图出口——那里维护的是权限矩阵，不是账号创建策略。
 */
const DEFAULT_ROLE = 'viewer'

/**
 * @param {unknown} role
 * @returns {boolean}
 */
function isValidRole(role) {
  return ROLES.includes(String(role ?? ''))
}

/**
 * 共享密钥校验。失败时已写好响应，返回 false。
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} reply
 */
function requireInternalToken(request, reply) {
  const expected = resolveInternalToken()
  if (!expected) {
    reply.code(503).send({ error: '内部密钥未配置（INTERNAL_TOKEN）' })
    return false
  }
  const got = request.headers['x-internal-token']
  if (typeof got !== 'string' || got !== expected) {
    reply.code(401).send({ error: '内部密钥不正确' })
    return false
  }
  return true
}

/**
 * 写入一行账号同步结果时统一更新 updated_at。
 * @param {import('better-sqlite3').Database} db
 * @param {string} id
 */
function touch(db, id) {
  db.prepare('UPDATE users SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), id)
}

/**
 * 把一个 ISO 时间串规整成可直接落库的值。
 * C 的 password_changed_at 可能为空，此时取创建时间——A 的中间件会把空的
 * password_changed_at 判定为「已过期」，而 A 的改密入口已下线，用户无处可改。
 * @param {unknown} value
 * @param {string} fallback
 */
function normalizePasswordChangedAt(value, fallback) {
  const text = String(value ?? '').trim()
  if (!text) return fallback
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString()
}

/**
 * 账号同步：C 推一条账号变动过来。
 *
 * 处理口径（对应设计文档 §3.1 的表格）：
 * - 创建：插入一行；C 的 role_a 为空表示无 A 权限，本地 status = disabled
 * - 停用 / 恢复：只改 status
 * - 改角色（空 → 有值）：角色取 C 的值，status = active
 * - 改角色（有值 → 空）：**role 不动**，status = disabled（保留历史角色便于审计）
 * - 删除：status = disabled 并清空密码哈希（不物理删除，避免业务外键失效）
 * - 改密：更新三个密码状态字段
 *
 * 版本仲裁：推送带的 `role_version_a` 不大于本地 `role_version` 时，
 * 角色相关字段不应用（其余字段如 display_name / team 仍更新）。
 */
function applyAccountUpsert(payload) {
  const user = payload?.user
  if (!user || typeof user !== 'object') {
    return { ok: false, code: 400, error: '缺少 user 载荷' }
  }

  const username = String(user.username ?? '').trim()
  if (!username) return { ok: false, code: 400, error: '用户名不能为空' }

  const db = getDb()
  const now = new Date().toISOString()
  const existing = findUserByUsername(username)

  const roleA = String(user.role_a ?? '').trim()
  // 空串是合法值（表示无 A 权限），非空必须在 A 的角色全集内
  if (roleA !== '' && !isValidRole(roleA)) {
    return { ok: false, code: 400, error: `A 角色不合法：${roleA}` }
  }

  const incomingVersion = Number(user.role_version_a ?? 0)
  if (!Number.isFinite(incomingVersion)) {
    return { ok: false, code: 400, error: '角色版本号不合法' }
  }

  const rawStatus = String(user.status ?? 'active') === 'disabled' ? 'disabled' : 'active'
  // C 的 role_a 为空等价于本地停用：A 本地用 status 表达「无权限」
  const status = roleA === '' ? 'disabled' : rawStatus

  const displayName = String(user.display_name ?? '').trim()
  const team = String(user.team ?? '').trim() || '未分组'
  const email = String(user.email ?? '').trim() || `${username}@cmss.chinamobile.com`
  const passwordChangedAt = normalizePasswordChangedAt(
    user.password_changed_at,
    existing?.created_at || now,
  )
  const mustChangePassword = user.must_change_password ? 1 : 0
  const passwordIsDefault = user.password_is_default ? 1 : 0
  const incomingSessionVersion = Number(user.session_version ?? 0)

  if (!existing) {
    // 新建：角色为空时依然落一行（status = disabled），
    // 否则 C 之后授予权限时 A 会收到一条「更新」却找不到行。
    const role = roleA === '' ? DEFAULT_ROLE : roleA
    db.prepare(
      `INSERT INTO users
        (id, username, password_hash, team, role, status, created_at, updated_at,
         password_changed_at, session_version, must_change_password, password_is_default,
         display_name, email, role_version)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      String(user.id || username),
      username,
      // 密码由 C 管，A 不再持有可校验的哈希；留空串以保留列语义
      '',
      team,
      role,
      status,
      now,
      now,
      passwordChangedAt,
      Number.isFinite(incomingSessionVersion) ? incomingSessionVersion : 1,
      mustChangePassword,
      passwordIsDefault,
      displayName,
      email,
      Number.isFinite(incomingVersion) ? incomingVersion : 0,
    )
    return { ok: true, action: 'created', username, sessionVersion: incomingSessionVersion }
  }

  const localVersion = Number(existing.role_version ?? 0)
  const applyRole = incomingVersion > localVersion

  // 收回权限（有值 → 空）：role 不动，只停用
  const nextRole = applyRole && roleA !== '' ? roleA : existing.role

  const sets = [
    'display_name = ?',
    'email = ?',
    'team = ?',
    'status = ?',
    'password_changed_at = ?',
    'must_change_password = ?',
    'password_is_default = ?',
  ]
  const values = [displayName, email, team, status, passwordChangedAt, mustChangePassword, passwordIsDefault]

  if (applyRole) {
    sets.push('role = ?')
    values.push(nextRole)
    sets.push('role_version = ?')
    values.push(incomingVersion)
  }

  // 会话版本只前进不后退：C 分配的值更大才应用
  if (Number.isFinite(incomingSessionVersion) && incomingSessionVersion > Number(resolveSessionVersion(existing))) {
    sets.push('session_version = ?')
    values.push(incomingSessionVersion)
  }

  // 删除推送：清空密码哈希（软删，保留行避免业务外键失效）
  if (payload.action === 'delete') {
    sets.push('password_hash = ?')
    values.push('')
  }

  values.push(existing.id)
  db.prepare(`UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(
    ...values.slice(0, -1),
    now,
    existing.id,
  )

  return {
    ok: true,
    action: 'updated',
    username,
    roleApplied: applyRole,
    localVersion,
    incomingVersion,
  }
}

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerSsoInternalRoutes(app) {
  /**
   * 账号同步。C 推送账号新增/变更/停用/删除。
   * 载荷形状见 C 的 syncPayload.buildAccountPayload。
   */
  app.post('/api/internal/sync-account', async (request, reply) => {
    if (!requireInternalToken(request, reply)) return
    const result = applyAccountUpsert(request.body)
    if (!result.ok) {
      return reply.code(result.code || 400).send({ error: result.error })
    }
    return result
  })

  /**
   * 会话失效。只接受更大的会话版本，旧 JWT 在下一次请求时失效。
   * 直接删除该用户已签发的 refresh/token 记录不是 A 的机制——A 用版本比对，
   * 所以这里只需要把版本推进。
   */
  app.post('/api/internal/session-revoke', async (request, reply) => {
    if (!requireInternalToken(request, reply)) return
    const body = request.body || {}
    const username = String(body.username ?? '').trim()
    const incoming = Number(body.session_version ?? 0)
    if (!username) return reply.code(400).send({ error: '缺少 username' })
    if (!Number.isFinite(incoming)) return reply.code(400).send({ error: '会话版本号不合法' })

    const row = findUserByUsername(username)
    if (!row) return reply.code(404).send({ error: '账号不存在', username })

    const local = Number(resolveSessionVersion(row))
    if (incoming <= local) {
      // 版本未前进：C 的重投或迟到消息，不报错也不改数据
      return { applied: false, localVersion: local, incomingVersion: incoming }
    }

    getDb()
      .prepare('UPDATE users SET session_version = ?, updated_at = ? WHERE id = ?')
      .run(incoming, new Date().toISOString(), row.id)
    return { applied: true, localVersion: local, incomingVersion: incoming }
  })

  /**
   * 对账视图。只返回设计文档 §4.9 要求的字段，不返回密码哈希与任何 token。
   */
  app.get('/api/internal/account-audit', async (request, reply) => {
    if (!requireInternalToken(request, reply)) return
    const rows = getDb()
      .prepare(
        `SELECT id, username, display_name, team, role, status, role_version,
                session_version, password_changed_at, must_change_password,
                password_is_default, updated_at
         FROM users ORDER BY username ASC`,
      )
      .all()
    return { items: rows, at: new Date().toISOString() }
  })

  /**
   * 角色清单。C 的用户管理页据此生成 A 角色下拉框，并做取值校验。
   * 返回存储角色全集与默认角色。
   */
  app.get('/api/internal/roles', async (request, reply) => {
    if (!requireInternalToken(request, reply)) return
    return {
      roles: [...ROLES],
      default_role: DEFAULT_ROLE,
      labels: { ...ROLE_LABELS },
    }
  })
}
