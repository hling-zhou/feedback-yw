import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Fastify from 'fastify'

/**
 * 内部接口（C 调用）的行为锁定。
 *
 * 这些接口是统一登录后唯一能写 A 的 users 表的入口，改错会直接影响
 * 账号权限与在线会话，因此逐条锁死：鉴权、创建、版本仲裁、收回权限、
 * 会话失效的单调性、对账字段边界。
 *
 * 注意：**不要在本文件顶部静态 import 任何会间接加载 db.js 的模块**
 * （包括 ssoInternal.js 本身）。ESM 的 import 会被提升到环境变量赋值之前执行，
 * db.js 在模块加载时就固定了 AUTH_DATABASE_PATH，一旦提升就会落到默认路径
 * server/data/auth.db —— 即真实的项目库，测试数据会写进生产账号表。
 * 这里改为在环境变量就绪后再动态 import。
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-sso-internal-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-sso-internal-xx'
process.env.AUTO_PUBLISH_CONFIG = 'false'
process.env.INTERNAL_TOKEN = 'test-internal-token'

const TOKEN = 'test-internal-token'
const HEADERS = { 'x-internal-token': TOKEN }

let sqliteAvailable = false
try {
  const { closeDb, getDb } = await import('../db.js')
  closeDb()
  getDb()
  closeDb()
  sqliteAvailable = true
} catch {
  sqliteAvailable = false
}

/** 被测路由在环境变量就绪后才加载，避免 ESM 提升导致库路径失效 */
const { registerSsoInternalRoutes } = await import('./ssoInternal.js')

/** 断言库路径确实指向临时目录，防止再次误写真实库 */
function assertTempDb() {
  const dbPath = process.env.AUTH_DATABASE_PATH || ''
  if (!dbPath.includes('fi-sso-internal-')) {
    throw new Error(`测试库路径异常，拒绝写入：${dbPath}`)
  }
}

/** @type {import('fastify').FastifyInstance} */
let app
/** @type {ReturnType<typeof import('../db.js').getDb>} */
let db

beforeAll(async () => {
  if (!sqliteAvailable) return
  assertTempDb()
  const { getDb } = await import('../db.js')
  db = getDb()
  app = Fastify()
  // 不挂 registerAuthHooks：内部接口本就免登录，这里只测接口自身
  registerSsoInternalRoutes(app)
  await app.ready()
})

afterAll(async () => {
  if (app) await app.close()
  if (sqliteAvailable) {
    const { closeDb } = await import('../db.js')
    closeDb()
  }
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** 读一行用户，便于断言落库结果 */
function readUser(username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username)
}

/**
 * 每次写库前再确认一次库路径。
 * 仅靠顶部设置环境变量不够保险——这条断言把「误写真实库」变成测试失败，
 * 而不是悄悄污染生产账号表。
 */
function guardDb() {
  assertTempDb()
}

function sync(payload, headers = HEADERS) {
  guardDb()
  return app.inject({
    method: 'POST',
    url: '/api/internal/sync-account',
    headers,
    payload,
  })
}

function revoke(payload, headers = HEADERS) {
  guardDb()
  return app.inject({
    method: 'POST',
    url: '/api/internal/session-revoke',
    headers,
    payload,
  })
}

function audit(headers = HEADERS) {
  return app.inject({ method: 'GET', url: '/api/internal/account-audit', headers })
}

function roles(headers = HEADERS) {
  return app.inject({ method: 'GET', url: '/api/internal/roles', headers })
}

/** 一条最小可用的账号推送 */
function userPayload(overrides = {}) {
  return {
    action: 'upsert',
    user: {
      username: 'zhangsan',
      display_name: '张三',
      email: 'zs@example.com',
      team: '综合管理组',
      role_a: 'editor',
      role_version_a: 1,
      session_version: 1,
      password_changed_at: '2026-12-01T00:00:00.000Z',
      must_change_password: false,
      password_is_default: false,
      ...overrides,
    },
  }
}

describe.runIf(sqliteAvailable)('内部接口鉴权', () => {
  it('缺少令牌返回 401', async () => {
    const res = await roles({})
    expect(res.statusCode).toBe(401)
  })

  it('令牌错误返回 401', async () => {
    const res = await roles({ 'x-internal-token': 'wrong' })
    expect(res.statusCode).toBe(401)
  })

  it('四个接口都要求令牌', async () => {
    expect((await sync(userPayload(), {})).statusCode).toBe(401)
    expect((await revoke({ username: 'x', session_version: 2 }, {})).statusCode).toBe(401)
    expect((await audit({})).statusCode).toBe(401)
    expect((await roles({})).statusCode).toBe(401)
  })
})

describe.runIf(sqliteAvailable)('角色清单', () => {
  it('返回四个存储角色与默认角色 viewer', async () => {
    const res = await roles()
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.roles).toEqual(['admin', 'editor', 'partial_editor', 'viewer'])
    expect(body.default_role).toBe('viewer')
    expect(body.labels.viewer).toBe('查看者')
  })
})

describe.runIf(sqliteAvailable)('账号创建', () => {
  it('有 A 权限时按 C 的角色落库且为启用', async () => {
    await sync(userPayload())
    const row = readUser('zhangsan')
    expect(row.role).toBe('editor')
    expect(row.status).toBe('active')
    expect(row.display_name).toBe('张三')
    expect(Number(row.role_version)).toBe(1)
  })

  it('无 A 权限时仍落一行但为停用，角色取默认 viewer', async () => {
    await sync({
      action: 'upsert',
      user: { username: 'lisi', role_a: '', role_version_a: 1, session_version: 1, team: '产品运营组' },
    })
    const row = readUser('lisi')
    expect(row.status).toBe('disabled')
    expect(row.role).toBe('viewer')
  })

  it('邮箱留空时按用户名生成', async () => {
    await sync({
      action: 'upsert',
      user: { username: 'noemail', role_a: 'viewer', role_version_a: 1, session_version: 1, team: '产品运营组', email: '' },
    })
    expect(readUser('noemail').email).toBe('noemail@cmss.chinamobile.com')
  })

  it('password_changed_at 为空时回退到创建时间，避免被判定已过期', async () => {
    await sync({
      action: 'upsert',
      user: { username: 'nopwat', role_a: 'viewer', role_version_a: 1, session_version: 1, team: '产品运营组', password_changed_at: '' },
    })
    const row = readUser('nopwat')
    expect(row.password_changed_at).toBeTruthy()
    expect(row.password_changed_at).toBe(row.created_at)
  })

  it('角色不在全集内时拒绝整条推送', async () => {
    const res = await sync(userPayload({ username: 'badrole', role_a: 'superuser' }))
    expect(res.statusCode).toBe(400)
    expect(readUser('badrole')).toBeUndefined()
  })

  it('用户名为空时拒绝', async () => {
    const res = await sync({ action: 'upsert', user: { username: '  ', role_a: 'viewer' } })
    expect(res.statusCode).toBe(400)
  })
})

describe.runIf(sqliteAvailable)('角色版本仲裁', () => {
  it('版本不大于本地时不覆盖角色，但其它字段照常更新', async () => {
    await sync(userPayload({ username: 'ver1', role_a: 'editor', role_version_a: 2 }))
    const res = await sync(
      userPayload({ username: 'ver1', role_a: 'admin', role_version_a: 2, display_name: '改名了' }),
    )
    expect(res.json().roleApplied).toBe(false)
    const row = readUser('ver1')
    expect(row.role).toBe('editor')
    expect(row.display_name).toBe('改名了')
  })

  it('版本更大时覆盖角色并记下新版本', async () => {
    await sync(userPayload({ username: 'ver2', role_a: 'editor', role_version_a: 1 }))
    const res = await sync(userPayload({ username: 'ver2', role_a: 'admin', role_version_a: 5 }))
    expect(res.json().roleApplied).toBe(true)
    const row = readUser('ver2')
    expect(row.role).toBe('admin')
    expect(Number(row.role_version)).toBe(5)
  })

  it('存量账号版本为 0，C 的版本 1 能覆盖', async () => {
    db.prepare(
      `INSERT INTO users (id, username, password_hash, team, role, status, created_at, updated_at, role_version)
       VALUES ('legacy-1','legacy','x','综合管理组','viewer','active','2026-01-01','2026-01-01',0)`,
    ).run()
    await sync(userPayload({ username: 'legacy', role_a: 'partial_editor', role_version_a: 1 }))
    expect(readUser('legacy').role).toBe('partial_editor')
  })
})

describe.runIf(sqliteAvailable)('权限收回与恢复', () => {
  it('收回权限时保留原角色、状态转停用', async () => {
    await sync(userPayload({ username: 'revoke1', role_a: 'admin', role_version_a: 1 }))
    await sync({
      action: 'upsert',
      user: { username: 'revoke1', role_a: '', role_version_a: 2, session_version: 3, team: '综合管理组' },
    })
    const row = readUser('revoke1')
    expect(row.role).toBe('admin')
    expect(row.status).toBe('disabled')
    expect(Number(row.session_version)).toBe(3)
  })

  it('恢复权限时角色取 C 的值、状态转启用', async () => {
    await sync(userPayload({ username: 'restore1', role_a: 'editor', role_version_a: 1 }))
    await sync({
      action: 'upsert',
      user: { username: 'restore1', role_a: '', role_version_a: 2, session_version: 4, team: '综合管理组' },
    })
    await sync({
      action: 'upsert',
      user: { username: 'restore1', role_a: 'viewer', role_version_a: 3, session_version: 5, team: '综合管理组' },
    })
    const row = readUser('restore1')
    expect(row.role).toBe('viewer')
    expect(row.status).toBe('active')
  })
})

describe.runIf(sqliteAvailable)('会话失效单调性', () => {
  it('版本更小时不应用', async () => {
    await sync(userPayload({ username: 'ses1', session_version: 5 }))
    const res = await revoke({ action: 'session_revoke', username: 'ses1', session_version: 3 })
    expect(res.json().applied).toBe(false)
    expect(Number(readUser('ses1').session_version)).toBe(5)
  })

  it('版本更大时应用', async () => {
    await sync(userPayload({ username: 'ses2', session_version: 5 }))
    const res = await revoke({ action: 'session_revoke', username: 'ses2', session_version: 9 })
    expect(res.json().applied).toBe(true)
    expect(Number(readUser('ses2').session_version)).toBe(9)
  })

  it('账号不存在返回 404', async () => {
    const res = await revoke({ action: 'session_revoke', username: 'nobody', session_version: 2 })
    expect(res.statusCode).toBe(404)
  })
})

describe.runIf(sqliteAvailable)('对账视图边界', () => {
  it('不返回密码哈希与任何 token 字段', async () => {
    await sync(userPayload({ username: 'audit1' }))
    const res = await audit()
    expect(res.statusCode).toBe(200)
    const body = res.json()
    const text = JSON.stringify(body)
    expect(text).not.toContain('password_hash')
    expect(text).not.toContain('$2a$')
    expect(text).not.toContain('token')
    // 对账需要的字段必须在
    const row = body.items.find((it) => it.username === 'audit1')
    expect(row).toMatchObject({
      username: 'audit1',
      role: 'editor',
      status: 'active',
      role_version: 1,
    })
  })
})
