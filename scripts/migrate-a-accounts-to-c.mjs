#!/usr/bin/env node
/**
 * 迁移脚本：把 A 平台（feedback-insights）的账号搬进 C（accounts 统一账号服务）。
 *
 * 依据：《DESIGN-两平台统一登录-独立账号服务-20261220》§4.3（密码合并规则）、
 * §7.2（迁移数据到 C）、§7.3（按 C 的数据补齐 A）。
 *
 * 本次是 **A → C 单向迁移**，不涉及 B，因此 §4.3 的三行规则退化为：
 * 所有账号都取 A 的密码哈希。B 接入时本脚本需扩展。
 *
 * 密码处理（12-24 用户拍板）：A 存的是裸 bcrypt（`$2a$10$...`），C 存的是带
 * 前缀的 `bcrypt$$2a$...`。迁移时**只加前缀，不重新哈希**——重新哈希需要
 * 明文，而我们既拿不到也不应索取；C 的 verifyPassword 剥掉前缀后正好
 * 用 A 的原哈希校验。
 *
 * id 归属（12-24 用户拍板）：C 的 admin 改用 A 的 id。A 侧有 6 张业务表
 * 通过 user_id 引用 admin（assistant_threads、message_bottles 等，含真实
 * 业务数据），改 A 的 id 风险远高于改 C。C 当前只有 1 个账号、5 条会话、
 * 12 条审计，可安全重放。
 *
 * position 字段（12-24 用户拍板）：丢弃。C 的表结构没有该列，后续会把 A 的
 * position 也去掉。
 *
 * 用法：
 *   node scripts/migrate-a-accounts-to-c.mjs \
 *     --a-db <A 的 auth.db 路径> \
 *     --c-db <C 的 accounts.db 路径> \
 *     [--dry-run]
 *
 * --dry-run 只读两端并打印将要写入的内容，不写库。
 *
 * 安全约束：脚本**只读** A 的库，只写 C 的库。
 */

import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import Database from 'better-sqlite3'

/** C 的班组枚举，与 accounts/teams.js 保持一致（脚本不能 import 到另一个仓库，故内联） */
const C_TEAMS = [
  'SDN运维产品组',
  '产品运营组',
  '弹性负载均衡产品研发组',
  '弹性负载均衡产品运营组',
  '弹性公网产品组',
  '科研管理组',
  '设计支撑组',
  '算网平台组',
  '算网应用组',
  '天池NFV平台模块团队',
  '天池SDN平台模块团队',
  '天池网关平台模块团队',
  '系统工程组',
  '虚拟网络产品组',
  '云网测试组',
  '专网产品组',
  '综合管理组',
  '其他',
]

/** C 的 A 角色取值域 */
const C_ROLES_A = ['admin', 'editor', 'partial_editor', 'viewer']

/** 唯一管理员的用户名，迁移后只有它 is_admin = 1 */
const ADMIN_USERNAME = 'admin'

/** 默认邮箱域名，与 C 的 createUser 规则一致 */
const EMAIL_DOMAIN = 'cmss.chinamobile.com'

const args = process.argv.slice(2)

/**
 * @param {string} name
 * @returns {string}
 */
function argValue(name) {
  const i = args.indexOf(name)
  if (i === -1) return ''
  return args[i + 1] || ''
}

const A_DB = argValue('--a-db')
const C_DB = argValue('--c-db')
const DRY_RUN = args.includes('--dry-run')

if (!A_DB || !C_DB) {
  console.error('用法: node scripts/migrate-a-accounts-to-c.mjs --a-db <A库> --c-db <C库> [--dry-run]')
  process.exit(1)
}

for (const [label, p] of [
  ['A 库', A_DB],
  ['C 库', C_DB],
]) {
  if (!fs.existsSync(p)) {
    console.error(`[失败] ${label} 不存在：${p}`)
    process.exit(1)
  }
}

/**
 * A 的哈希是裸 bcrypt，C 需要 `bcrypt$` 前缀。
 * 已经是带前缀或 pbkdf2 的原样返回，避免重复加前缀。
 * @param {string} hash
 */
function toCHashFormat(hash) {
  const value = String(hash || '')
  if (!value) return ''
  if (value.startsWith('bcrypt$')) return value
  if (value.startsWith('pbkdf2_sha256$')) return value
  if (value.startsWith('$2a$') || value.startsWith('$2b$') || value.startsWith('$2y$')) {
    return `bcrypt$${value}`
  }
  return value
}

/**
 * A 的角色 → C 的 role_a / role_b。
 * §7.2：唯一管理员 role_a = role_b = admin；其他账号 role_a 取 A 原角色、role_b = user。
 * @param {string} username
 * @param {string} roleA
 */
function mapRoles(username, roleA) {
  if (username === ADMIN_USERNAME) return { roleA: 'admin', roleB: 'admin', isAdmin: 1 }
  return {
    roleA: C_ROLES_A.includes(roleA) ? roleA : 'viewer',
    roleB: 'user',
    isAdmin: 0,
  }
}

/** @param {string} username @param {string} email */
function resolveEmail(username, email) {
  const value = String(email || '').trim()
  return value || `${username}@${EMAIL_DOMAIN}`
}

// A 库需要可写：迁移末尾要把 A 的 role_version 基线抬到与 C 一致，
// 否则 A 改角色会被 C 以「版本落后」反复拒绝。除这一列外不写 A 的任何数据。
const aDb = new Database(A_DB)
const cDb = new Database(C_DB)

/**
 * @typedef {object} MigrationRow
 * @property {string} id
 * @property {string} username
 * @property {string} password_hash
 * @property {string} display_name
 * @property {string} email
 * @property {string} team
 * @property {string} role_a
 * @property {string} role_b
 * @property {number} is_admin
 * @property {string} status
 * @property {number} must_change_password
 * @property {number} password_is_default
 * @property {string} password_changed_at
 * @property {string} created_at
 * @property {string} updated_at
 */

/** @type {MigrationRow[]} */
const rows = []

const aUsers = aDb
  .prepare(
    `SELECT id, username, password_hash, display_name, email, team, role, status,
            must_change_password, password_is_default, password_changed_at,
            created_at, updated_at
     FROM users
     ORDER BY username ASC`,
  )
  .all()

for (const u of aUsers) {
  const roles = mapRoles(u.username, u.role)
  rows.push({
    id: u.id,
    username: u.username,
    password_hash: toCHashFormat(u.password_hash),
    // display_name 为空时保留空串：C 前端有 `display_name || username` 回退
    display_name: String(u.display_name || ''),
    email: resolveEmail(u.username, u.email),
    team: String(u.team || ''),
    role_a: roles.roleA,
    role_b: roles.roleB,
    is_admin: roles.isAdmin,
    status: u.status === 'disabled' ? 'disabled' : 'active',
    // §7.2：取 A 密码时三个状态字段原样搬
    must_change_password: Number(u.must_change_password) ? 1 : 0,
    password_is_default: Number(u.password_is_default) ? 1 : 0,
    password_changed_at: u.password_changed_at || u.created_at,
    created_at: u.created_at,
    updated_at: u.updated_at,
  })
}

/** 预检查：列出会阻止迁移的问题 */
const problems = []

for (const r of rows) {
  if (!r.username) problems.push(`存在用户名为空的记录（id=${r.id}）`)
  if (!r.password_hash) problems.push(`${r.username}：缺少密码哈希`)
  if (!r.password_hash.startsWith('bcrypt$') && !r.password_hash.startsWith('pbkdf2_sha256$')) {
    problems.push(`${r.username}：密码哈希格式无法识别`)
  }
  if (!C_TEAMS.includes(r.team)) {
    problems.push(`${r.username}：班组「${r.team}」不在 C 的 18 项枚举内`)
  }
}

const admins = rows.filter((r) => r.is_admin === 1)
if (admins.length !== 1) {
  problems.push(`唯一管理员必须恰好 1 个，实际 ${admins.length} 个`)
} else {
  const a = admins[0]
  if (a.username !== ADMIN_USERNAME) problems.push(`唯一管理员应为 ${ADMIN_USERNAME}，实际 ${a.username}`)
  if (a.status !== 'active') problems.push('唯一管理员必须处于启用状态')
  if (a.role_a !== 'admin' || a.role_b !== 'admin') problems.push('唯一管理员的两个角色都应为 admin')
}

// 用户名重复检查
const seen = new Set()
for (const r of rows) {
  const key = r.username.toLowerCase()
  if (seen.has(key)) problems.push(`用户名重复（忽略大小写）：${r.username}`)
  seen.add(key)
}

if (problems.length) {
  console.error('[失败] 迁移前检查未通过：')
  for (const p of problems) console.error('  - ' + p)
  aDb.close()
  cDb.close()
  process.exit(1)
}

/** 打印迁移计划 */
console.log('='.repeat(64))
console.log(DRY_RUN ? '  迁移演练（不写库）' : '  迁移执行')
console.log('='.repeat(64))
console.log(`A 库：${A_DB}`)
console.log(`C 库：${C_DB}`)
console.log('')

console.log('待写入 C 的账号：')
for (const r of rows) {
  const flag = r.is_admin ? ' [唯一管理员]' : ''
  const def = r.password_is_default ? ' [仍用默认密码]' : ''
  const must = r.must_change_password ? ' [需首登改密]' : ''
  console.log(
    `  ${r.username.padEnd(16)} role_a=${r.role_a.padEnd(8)} role_b=${r.role_b.padEnd(6)} status=${r.status}${flag}${def}${must}`,
  )
}
console.log('')

const cExisting = cDb.prepare('SELECT id, username FROM users').all()
console.log(`C 现有账号：${cExisting.map((u) => u.username).join(', ') || '（空）'}`)

// id 冲突检查：C 里已存在的 id 若与 A 不同，需要改主键
const cByName = new Map(cExisting.map((u) => [u.username.toLowerCase(), u]))
/** 需要改主键的账号：C 已有该用户名但 id 与 A 不同 */
const idRewrites = []
for (const r of rows) {
  const hit = cByName.get(r.username.toLowerCase())
  if (hit && hit.id !== r.id) {
    idRewrites.push({ username: r.username, from: hit.id, to: r.id })
  }
}

if (idRewrites.length) {
  console.log('')
  console.log('需要改写主键（C 已有同名账号但 id 不同）：')
  for (const w of idRewrites) console.log(`  ${w.username}: ${w.from} → ${w.to}`)
}

/** C 中引用 user_id 的表，改主键时要同步更新 */
const USER_REF_TABLES = ['sessions', 'audit_events']

if (DRY_RUN) {
  console.log('')
  console.log('[演练结束] 未写入任何数据。去掉 --dry-run 执行真实迁移。')
  aDb.close()
  cDb.close()
  process.exit(0)
}

// ---- 真实迁移：单事务，失败整体回滚 ----
const upsert = cDb.prepare(
  `INSERT INTO users (
     id, username, password_hash, display_name, email, team, role_a, role_b,
     is_admin, status, must_change_password, password_is_default, password_changed_at,
     created_at, updated_at, role_version_a, role_version_b, session_version
   ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(username) DO UPDATE SET
     id = excluded.id,
     password_hash = excluded.password_hash,
     display_name = excluded.display_name,
     email = excluded.email,
     team = excluded.team,
     role_a = excluded.role_a,
     role_b = excluded.role_b,
     is_admin = excluded.is_admin,
     status = excluded.status,
     must_change_password = excluded.must_change_password,
     password_is_default = excluded.password_is_default,
     password_changed_at = excluded.password_changed_at,
     updated_at = excluded.updated_at`,
)

const run = cDb.transaction(() => {
  // 1. C 已有同名账号但 id 与 A 不同（典型是 admin）：直接删掉旧行，
  //    由下面的 upsert 按 A 的 id 重新插入。引用表（sessions/audit_events）
  //    里的 user_id 同步改到 A 的 id 上，保证引用不断。
  //    不先改主键再插：users.username 有唯一约束，中间态会撞约束。
  for (const w of idRewrites) {
    cDb.prepare('DELETE FROM users WHERE id = ?').run(w.from)
    for (const t of USER_REF_TABLES) {
      cDb.prepare(`UPDATE ${t} SET user_id = ? WHERE user_id = ?`).run(w.to, w.from)
    }
  }

  // 2. 写入（或覆盖）账号
  for (const r of rows) {
    upsert.run(
      r.id,
      r.username,
      r.password_hash,
      r.display_name,
      r.email,
      r.team,
      r.role_a,
      r.role_b,
      r.is_admin,
      r.status,
      r.must_change_password,
      r.password_is_default,
      r.password_changed_at,
      r.created_at,
      r.updated_at,
      // §7.2：C 侧版本从 1 开始，A 侧首推版本 1 能覆盖
      1,
      1,
      // session_version 归 1：与 A 的现有会话隔离，迁移后需重新登录
      1,
    )
  }

  // 3. 迁移会让 C 现有会话失效（session_version 已改），清掉避免悬空
  cDb.prepare('DELETE FROM sessions').run()

  return rows.length
})

/**
 * 版本基线对齐（必须在迁移后做，否则 A 改角色会被 C 一直拒绝）。
 *
 * 问题：A 的 `role_version` 是新加的列，存量账号全为 0。A 首次改角色时
 * 自增为 1 并回传 C；但 C 的 `role_version_a` 是从 1 起（若 C 里该账号
 * 被改过，可能已经是 2、3），回传版本不大于 C 的本地版本 → C 返回 409
 * 「角色版本落后」，A 侧表现为「改不了角色」。
 *
 * 做法：把 A 的 `role_version` 对齐为 C 的 `role_version_a`。两端同基线后，
 * A 下一次修改自增必定大于 C 的当前值，回传才会被接受。
 *
 * 这一步**会写 A 的库**，与「只读 A」的原则不同——这是唯一需要写 A 的地方，
 * 且只写 role_version 一列、只做取齐，不改变任何角色值。
 * 不这样做，迁移后 A 的角色修改功能就是坏的。
 */
function alignRoleVersionBaseline() {
  const rows = aDb
    .prepare(`SELECT username, role_version FROM users`)
    .all()
    .map((r) => ({ username: r.username, aVersion: Number(r.role_version || 0) }))

  const plan = []
  for (const r of rows) {
    const cRow = cDb
      .prepare('SELECT role_version_a FROM users WHERE username = ?')
      .get(r.username)
    if (!cRow) continue
    const cVersion = Number(cRow.role_version_a || 0)
    if (cVersion > r.aVersion) {
      plan.push({ username: r.username, from: r.aVersion, to: cVersion })
    }
  }
  return plan
}

const alignPlan = alignRoleVersionBaseline()

let written = 0
try {
  written = run()
} catch (err) {
  console.error('[失败] 迁移事务回滚：', err.message)
  aDb.close()
  cDb.close()
  process.exit(1)
}

// ---- 对齐 A 的 role_version 基线 ----
// A 是存量角色的真源，但版本号是后加的列（全 0）。C 若已推进过版本，
// A 的自增就永远追不上，改角色会被 C 拒收。这里把 A 的版本抬到 C 的值。
if (alignPlan.length) {
  const upd = aDb.prepare('UPDATE users SET role_version = ? WHERE username = ?')
  const alignTx = aDb.transaction(() => {
    for (const p of alignPlan) upd.run(p.to, p.username)
  })
  alignTx()
  console.log('')
  console.log('已对齐 A 的角色版本基线（否则 A 改角色会被 C 以「版本落后」拒绝）：')
  for (const p of alignPlan) console.log(`  ${p.username}: v${p.from} → v${p.to}`)
}

// ---- 迁移后断言 ----
const checks = []

const total = cDb.prepare('SELECT COUNT(*) n FROM users').get().n
checks.push({ name: `C 账号数 = ${rows.length}`, ok: total === rows.length, detail: `实际 ${total}` })

const adminRows = cDb.prepare('SELECT username FROM users WHERE is_admin = 1').all()
checks.push({
  name: '唯一管理员恰好 1 个',
  ok: adminRows.length === 1 && adminRows[0].username === ADMIN_USERNAME,
  detail: adminRows.map((r) => r.username).join(',') || '无',
})

const adminRow = cDb.prepare('SELECT * FROM users WHERE username = ?').get(ADMIN_USERNAME)
checks.push({
  name: '管理员 role_a=role_b=admin 且启用',
  ok:
    adminRow?.role_a === 'admin' &&
    adminRow?.role_b === 'admin' &&
    adminRow?.status === 'active',
  detail: adminRow ? `${adminRow.role_a}/${adminRow.role_b}/${adminRow.status}` : '缺失',
})

const badHash = cDb
  .prepare(
    `SELECT username FROM users
     WHERE password_hash NOT LIKE 'bcrypt$%' AND password_hash NOT LIKE 'pbkdf2_sha256$%'`,
  )
  .all()
checks.push({
  name: '所有密码哈希带可识别前缀',
  ok: badHash.length === 0,
  detail: badHash.map((r) => r.username).join(',') || '全部合规',
})

const badTeam = cDb
  .prepare(`SELECT username, team FROM users`)
  .all()
  .filter((r) => !C_TEAMS.includes(r.team))
checks.push({
  name: '所有班组在 18 项枚举内',
  ok: badTeam.length === 0,
  detail: badTeam.map((r) => `${r.username}:${r.team}`).join(',') || '全部合规',
})

const orphanSessions = cDb
  .prepare('SELECT COUNT(*) n FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE u.id IS NULL')
  .get().n
checks.push({ name: '无悬空会话', ok: orphanSessions === 0, detail: `悬空 ${orphanSessions} 条` })

const orphanAudit = cDb
  .prepare(
    'SELECT COUNT(*) n FROM audit_events a WHERE a.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = a.user_id)',
  )
  .get().n
checks.push({ name: '无悬空审计引用', ok: orphanAudit === 0, detail: `悬空 ${orphanAudit} 条` })

console.log('')
console.log('-'.repeat(64))
console.log('迁移后校验：')
let allOk = true
for (const c of checks) {
  if (!c.ok) allOk = false
  console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}（${c.detail}）`)
}

console.log('')
console.log(`已写入 ${written} 个账号到 C。`)

if (!allOk) {
  console.error('[失败] 部分校验未通过，请检查上面的 ✗ 项。数据已写入，可用备份回滚。')
  aDb.close()
  cDb.close()
  process.exit(1)
}

// ---- 提醒项：这些会影响用户下一步的行为 ----
console.log('')
console.log('需要提醒的账号：')
const warnings = []
for (const r of rows) {
  if (r.password_is_default === 1) {
    warnings.push(`${r.username}：仍在使用系统初始密码，迁入 C 后须用 C 的默认密码登录`)
  }
  if (r.must_change_password === 1 && r.password_is_default === 0) {
    warnings.push(`${r.username}：从未成功登录过，首次登录 C 仍需改密`)
  }
}
warnings.push('所有账号的 C 会话版本已归 1，迁移后需重新登录 C')
if (!warnings.length) console.log('  （无）')
for (const w of warnings) console.log('  - ' + w)

const droppedPosition = aDb
  .prepare(`SELECT username, position FROM users WHERE position IS NOT NULL AND position != ''`)
  .all()
if (droppedPosition.length) {
  console.log('')
  console.log('已丢弃的 position（C 无此列，后续会从 A 移除）：')
  for (const r of droppedPosition) console.log(`  - ${r.username}: ${r.position}`)
}

aDb.close()
cDb.close()
console.log('')
console.log('='.repeat(64))
console.log('  迁移完成')
console.log('='.repeat(64))
