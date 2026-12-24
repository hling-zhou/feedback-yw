import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * A13 角色回传：在 A 里改角色必须先回传 C，C 接受后才保存本地。
 *
 * 这里用 mock 替换对 C 的 HTTP 调用，只验证 A 侧的行为契约：
 * - 回传成功：本地保存，且用 C 返回的 session_version / role_version_a
 * - C 不可达：不保存本地，返回 503 与明确文案
 * - C 拒绝：不保存本地，透传 C 的错误码
 * - 唯一管理员：直接 403，**不发起回传**（否则会与 C 永远打架）
 *
 * 注意：本文件顶部**不静态 import 任何会加载 db.js 的模块**。
 * ESM 的 import 会被提升到环境变量赋值之前，db.js 在模块加载时就固定了
 * AUTH_DATABASE_PATH，一旦提升就会落到 server/data/auth.db（真实库）。
 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-role-report-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-role-report-xx'
process.env.AUTO_PUBLISH_CONFIG = 'false'
process.env.INTERNAL_TOKEN = 'test-internal-token'
process.env.ACCOUNTS_SERVICE_BASE = 'http://accounts.test'

let sqliteAvailable = false
try {
  const { closeDb, getDb } = await import('./db.js')
  closeDb()
  getDb()
  closeDb()
  sqliteAvailable = true
} catch {
  sqliteAvailable = false
}

/** 被测模块在环境变量就绪后才加载 */
const { getDb, closeDb } = await import('./db.js')
const usersMod = await import('./users.js')
const accountsService = await import('./accountsService.js')

/** @type {ReturnType<typeof import('./db.js').getDb>} */
let db

beforeAll(() => {
  if (!sqliteAvailable) return
  const dbPath = process.env.AUTH_DATABASE_PATH || ''
  if (!dbPath.includes('fi-role-report-')) {
    throw new Error(`测试库路径异常，拒绝写入：${dbPath}`)
  }
  db = getDb()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  // 环境变量可能被单个用例改动（例如验证「未配置」分支），每次复位
  process.env.ACCOUNTS_SERVICE_BASE = 'http://accounts.test'
  process.env.INTERNAL_TOKEN = 'test-internal-token'
})

afterAll(() => {
  if (sqliteAvailable) closeDb()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** 造一个账号，返回其行 */
function seed(username, { role = 'viewer', roleVersion = 0, sessionVersion = 1 } = {}) {
  db.prepare(
    `INSERT INTO users (id, username, password_hash, team, role, status,
       created_at, updated_at, password_changed_at, session_version, role_version)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    `id-${username}`,
    username,
    'x',
    '综合管理组',
    role,
    'active',
    '2026-01-01',
    '2026-01-01',
    '2026-01-01',
    sessionVersion,
    roleVersion,
  )
  return usersMod.findUserByUsername(username)
}

describe.runIf(sqliteAvailable)('accountsService 错误归一化', () => {
  it('未配置地址时抛 AccountsServiceUnavailable', async () => {
    delete process.env.ACCOUNTS_SERVICE_BASE
    await expect(
      accountsService.reportRoleToAccounts({ username: 'x', roleA: 'viewer', roleVersion: 1 }),
    ).rejects.toBeInstanceOf(accountsService.AccountsServiceUnavailable)
  })

  it('未配置密钥时抛 AccountsServiceUnavailable', async () => {
    delete process.env.INTERNAL_TOKEN
    await expect(
      accountsService.reportRoleToAccounts({ username: 'x', roleA: 'viewer', roleVersion: 1 }),
    ).rejects.toBeInstanceOf(accountsService.AccountsServiceUnavailable)
  })

  it('网络失败归一化为 AccountsServiceUnavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')),
    )
    await expect(
      accountsService.reportRoleToAccounts({ username: 'x', roleA: 'viewer', roleVersion: 1 }),
    ).rejects.toBeInstanceOf(accountsService.AccountsServiceUnavailable)
  })

  it('5xx 归一化为 AccountsServiceUnavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: async () => ({ message: 'bad gateway' }),
      }),
    )
    await expect(
      accountsService.reportRoleToAccounts({ username: 'x', roleA: 'viewer', roleVersion: 1 }),
    ).rejects.toBeInstanceOf(accountsService.AccountsServiceUnavailable)
  })

  it('4xx 归一化为 AccountsServiceRejected 并保留 code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({ message: '唯一管理员的角色不能被修改', code: 'admin_protected' }),
      }),
    )
    await expect(
      accountsService.reportRoleToAccounts({ username: 'x', roleA: 'viewer', roleVersion: 1 }),
    ).rejects.toMatchObject({ name: 'AccountsServiceRejected', code: 'admin_protected', status: 403 })
  })

  it('成功时返回 data 字段', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          data: { role_a: 'editor', role_version_a: 2, status: 'active', session_version: 7 },
        }),
      }),
    )
    const out = await accountsService.reportRoleToAccounts({
      username: 'x',
      roleA: 'editor',
      roleVersion: 2,
    })
    expect(out).toEqual({
      role_a: 'editor',
      role_version_a: 2,
      status: 'active',
      session_version: 7,
    })
  })
})

describe.runIf(sqliteAvailable)('updateUser 接受 C 分配的版本', () => {
  it('传 sessionVersion 时直接覆盖而非自增', async () => {
    const row = seed('veruser', { sessionVersion: 3, roleVersion: 2 })
    await usersMod.updateUser(row.id, { role: 'editor' }, null, {
      sessionVersion: 9,
      roleVersion: 5,
    })
    const after = usersMod.findUserById(row.id)
    expect(Number(after.session_version)).toBe(9)
    expect(Number(after.role_version)).toBe(5)
    expect(after.role).toBe('editor')
  })

  it('不传时保持旧的本地自增行为', async () => {
    const row = seed('legacyver', { sessionVersion: 3, roleVersion: 0 })
    await usersMod.updateUser(row.id, { role: 'editor' }, null)
    const after = usersMod.findUserById(row.id)
    expect(Number(after.session_version)).toBe(4)
  })

  it('只改中文名不改版本', async () => {
    const row = seed('nameonly', { sessionVersion: 3, roleVersion: 1 })
    await usersMod.updateUser(row.id, { displayName: '新名字' }, null, {})
    const after = usersMod.findUserById(row.id)
    expect(Number(after.session_version)).toBe(3)
    expect(Number(after.role_version)).toBe(1)
    expect(after.display_name).toBe('新名字')
  })
})
