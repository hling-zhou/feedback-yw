import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { initBusinessSchema } from './businessDb.js'
import { TEAM_MIGRATION_MAP } from '../src/domain/userProfile.js'
import { ROLES } from '../src/domain/auth/permissions.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.SERVER_DATA_DIR || path.join(__dirname, 'data')
const DB_PATH = process.env.AUTH_DATABASE_PATH || path.join(DATA_DIR, 'auth.db')

/**
 * 把角色清单拼成 SQL CHECK 里的取值列表。
 * 角色真源是 src/domain/auth/permissions.js 的 ROLES，此处只做格式转换，
 * 避免建表语句里再手抄一份枚举。
 * @param {readonly string[]} values
 */
function sqlEnum(values) {
  return values.map((v) => `'${v}'`).join(', ')
}

/** @type {import('better-sqlite3').Database | null} */
let db = null

export function getDb() {
  if (db) return db
  fs.mkdirSync(DATA_DIR, { recursive: true })
  db = new Database(DB_PATH)
  db.pragma('journal_mode = WAL')
  // SQLITE_BUSY 防线（11-27 生产事故）：MCP 启动期 getDb() 同步迁移撞上 API 进程
  // 持有的写锁，better-sqlite3 默认 busy_timeout 5s 超时即抛——进程冻结在启动
  // 初始化（活而不 listen，PM2 照常显示 online，nginx 502 长达 3 天无人察觉）。
  // 30s 等待窗口覆盖 API 长写事务（导入/批量打标/快照重建），撞锁从「即崩」变「等待」。
  db.pragma('busy_timeout = 30000')
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      team TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN (${sqlEnum(ROLES)})),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
  `)
  initBusinessSchema()
  migrateUsersSchema(db)
  return db
}

/** @param {import('better-sqlite3').Database} database */
function migrateUsersSchema(database) {
  const cols = database.prepare('PRAGMA table_info(users)').all()
  const colNames = new Set(cols.map((c) => c.name))

  if (!colNames.has('password_changed_at')) {
    database.exec(`ALTER TABLE users ADD COLUMN password_changed_at TEXT`)
    database
      .prepare(`UPDATE users SET password_changed_at = created_at WHERE password_changed_at IS NULL`)
      .run()
  }

  if (!colNames.has('session_version')) {
    database.exec(`ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0`)
  }

  // 顺序要紧：migrateUserRoleConstraint 会以硬编码列清单重建 users 表，
  // 在它之前新增的列会被重建过程丢弃，故加列必须排在其后。
  migrateUserRoleConstraint(database)
  migrateMustChangePassword(database)
  migratePositionAndTeamEnum(database)
  migrateDefaultPasswordFlag(database)
  migrateDisplayName(database)
  migrateEmail(database)
  migrateRoleVersion(database)
}

/**
 * A 自己的角色版本，对应 C 的 `role_version_a`。
 *
 * 用途：C 推送角色变动时用它判断先后——版本号大于本地记录的才应用，
 * 应用后记下该版本。存量账号一律为 0，而 C 的角色版本从 1 开始，
 * 所以 C 的首批版本 1 校准推送必定能覆盖存量角色。
 *
 * 顺序要紧：必须排在 migrateUserRoleConstraint 之后（该函数重建 users 表，
 * 硬编码列清单里没有本列，排在前面会被丢弃）。
 *
 * @param {import('better-sqlite3').Database} database
 */
function migrateRoleVersion(database) {
  const colNames = new Set(
    database.prepare('PRAGMA table_info(users)').all().map((c) => c.name),
  )
  if (colNames.has('role_version')) return
  database.exec(`ALTER TABLE users ADD COLUMN role_version INTEGER NOT NULL DEFAULT 0`)
}

/**
 * 新增中文名（display_name）字段。
 *
 * 顺序要紧：migrateUserRoleConstraint 会以硬编码列清单重建 users 表，
 * 在它之前新增的列会被重建过程丢弃，故加列必须排在其后。
 * 存量值为空串，展示时由应用层回退到 username。
 *
 * @param {import('better-sqlite3').Database} database
 */
function migrateDisplayName(database) {
  const colNames = new Set(
    database.prepare('PRAGMA table_info(users)').all().map((c) => c.name),
  )
  if (colNames.has('display_name')) return
  database.exec(`ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT ''`)
}

/**
 * 新增邮箱（email）字段。
 *
 * 顺序要紧：migrateUserRoleConstraint 会以硬编码列清单重建 users 表，
 * 在它之前新增的列会被重建过程丢弃，故加列必须排在其后。
 * 存量值为空串，应用层在 createUser 时为空则自动生成 username@cmss.chinamobile.com。
 *
 * @param {import('better-sqlite3').Database} database
 */
function migrateEmail(database) {
  const colNames = new Set(
    database.prepare('PRAGMA table_info(users)').all().map((c) => c.name),
  )
  if (colNames.has('email')) return
  database.exec(`ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''`)
}

/**
 * 标记「该账号当前使用的仍是系统统一初始密码」。
 * bcrypt 无法反比明文，只能靠这一列判断，用于首次登录改密页回显默认密码明文。
 * 存量账号一律视为非默认密码（0），仅新建/重置时由应用逻辑写入。
 *
 * @param {import('better-sqlite3').Database} database
 */
function migrateDefaultPasswordFlag(database) {
  const colNames = new Set(
    database.prepare('PRAGMA table_info(users)').all().map((c) => c.name),
  )
  if (colNames.has('password_is_default')) return
  database.exec(`ALTER TABLE users ADD COLUMN password_is_default INTEGER NOT NULL DEFAULT 0`)
}

/**
 * 新增岗位字段，并把存量班组值迁到新枚举。
 *
 * 顺序要紧：migrateUserRoleConstraint 会以硬编码列清单重建 users 表，
 * 在它之前新增的列会被重建过程丢弃，故本次加列必须排在其后。
 *
 * 幂等性：加列靠 PRAGMA 判断；班组改写靠「旧值 → 新值」定向 UPDATE，
 * 改写后旧值不再存在，重复执行自然无操作，无需额外标记表。
 *
 * @param {import('better-sqlite3').Database} database
 */
function migratePositionAndTeamEnum(database) {
  const colNames = new Set(
    database.prepare('PRAGMA table_info(users)').all().map((c) => c.name),
  )
  if (!colNames.has('position')) {
    database.exec(`ALTER TABLE users ADD COLUMN position TEXT NOT NULL DEFAULT ''`)
  }

  const update = database.prepare(`UPDATE users SET team = ? WHERE team = ?`)
  for (const [legacy, mapped] of Object.entries(TEAM_MIGRATION_MAP)) {
    if (legacy === mapped) continue
    update.run(mapped, legacy)
  }
}

/**
 * 首次登录强制改密。仅在列首次建立时回填一次存量账号：
 * 把「审计日志中查不到 auth.login 记录」的账号标记为须改密，即创建后从未成功登录过的账号。
 * 回填只跑一次，避免改密后尚未重新登录的账号在下次启动时被重新标记。
 *
 * @param {import('better-sqlite3').Database} database
 */
function migrateMustChangePassword(database) {
  const colNames = new Set(
    database.prepare('PRAGMA table_info(users)').all().map((c) => c.name),
  )
  if (colNames.has('must_change_password')) return

  database.exec(`ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0`)

  const auditTable = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'audit_log'")
    .get()
  if (!auditTable) return

  database
    .prepare(
      `UPDATE users SET must_change_password = 1
       WHERE NOT EXISTS (
         SELECT 1 FROM audit_log
         WHERE audit_log.action = 'auth.login'
           AND (audit_log.user_id = users.id OR audit_log.username = users.username)
       )`,
    )
    .run()
}

/** @param {import('better-sqlite3').Database} database */
function migrateUserRoleConstraint(database) {
  const row = database
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get()
  if (!row?.sql || String(row.sql).includes('partial_editor')) return

  // 重建列清单：基础列 + 当前表里已存在的其它列。
  // 只写死基础列会让「重建之前已加过的列」被静默丢弃（历史上 position /
  // display_name / email 等都靠本函数之后再加列绕开）。这里改为动态带上
  // 已存在的额外列，重建不再与加列顺序耦合。
  const BASE_COLS = new Set([
    'id',
    'username',
    'password_hash',
    'team',
    'role',
    'status',
    'created_at',
    'updated_at',
    'password_changed_at',
    'session_version',
  ])
  const extraCols = database
    .prepare('PRAGMA table_info(users)')
    .all()
    .map((c) => c.name)
    .filter((name) => !BASE_COLS.has(name))

  const extraDefs = extraCols
    .map((name) => {
      const info = database
        .prepare('PRAGMA table_info(users)')
        .all()
        .find((c) => c.name === name)
      const type = info?.type || 'TEXT'
      const notNull = info?.notnull ? ' NOT NULL' : ''
      const dflt = info?.dflt_value != null ? ` DEFAULT ${info.dflt_value}` : ''
      return `      ${name} ${type}${notNull}${dflt}`
    })
    .join(',\n')

  const extraColList = extraCols.length ? `,\n      ${extraCols.join(', ')}` : ''
  const extraSelectList = extraCols.length ? `,\n      ${extraCols.join(', ')}` : ''

  database.exec(`
    BEGIN IMMEDIATE;
    CREATE TABLE users_new (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      team TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN (${sqlEnum(ROLES)})),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      password_changed_at TEXT,
      session_version INTEGER NOT NULL DEFAULT 0${extraDefs ? `,\n${extraDefs}` : ''}
    );
    INSERT INTO users_new (
      id, username, password_hash, team, role, status,
      created_at, updated_at, password_changed_at, session_version${extraColList}
    )
    SELECT
      id, username, password_hash, team, role, status,
      created_at, updated_at, password_changed_at, COALESCE(session_version, 0)${extraSelectList}
    FROM users;
    DROP TABLE users;
    ALTER TABLE users_new RENAME TO users;
    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
    COMMIT;
  `)
}

export function closeDb() {
  if (db) {
    db.close()
    db = null
  }
}
