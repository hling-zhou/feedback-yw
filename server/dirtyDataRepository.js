/**
 * 竞对保障·数据不一致清理——数据层。
 * 设计真源：docs/DESIGN-竞对保障数据不一致清理.md（2026-12-07 定稿）。
 *
 * 职责：
 *  - 主表 competitor_dirty_records 的导入（新去重键 INSERT OR IGNORE）、查询、状态机、统计；
 *  - 配置三把 meta（IMAP 邮箱 / 关注账号三组 / main_type→产品映射）读写；
 *  - 优先级按关注账号配置动态计算（不落库，改动即时生效）。
 *
 * 建表在 businessDb.initBusinessSchema 主 exec 内（幂等），本文件不建表。
 */
import { getDb } from './db.js'
import { storageRepository } from './storageRepository.js'

export const META_KEY_DIRTY_EMAIL_CONFIG = 'competitor_dirty_email_config_v1'
export const META_KEY_DIRTY_WATCHED_ACCOUNTS = 'competitor_dirty_watched_accounts_v1'
export const META_KEY_DIRTY_TYPE_PRODUCT_MAP = 'competitor_dirty_type_product_map_v1'
export const META_KEY_DIRTY_REPORT_CONFIG = 'competitor_dirty_report_config_v1'

export const DIRTY_STATUS_VALUES = /** @type {const} */ (['pending', 'ignored', 'cleaned', 'uncleanable'])
export const DIRTY_STATUS_LABELS = { pending: '待处理', ignored: '不予处理', cleaned: '已清理', uncleanable: '无法清理' }
export const DIRTY_PRIORITY_ORDER = { high: 0, medium: 1, low: 2 }

/** IMAP 邮箱配置（授权码页面粘贴，不硬编码；默认值见设计 §2.2）。 */
export const DEFAULT_DIRTY_EMAIL_CONFIG = /** @type {DirtyEmailConfig} */ ({
  enabled: false,
  imapHost: 'imap.cmss.chinamobile.com',
  imapPort: 993,
  imapUser: 'zhangnan1@cmss.chinamobile.com',
  imapTls: true,
  imapAuthCode: '',
  subjectKeyword: '竞品账号不一致数据',
})

/** 关注账号三组（01:05 拍板：低组显式可维护；三组都未命中兜底=低）。初始值 = 需求原文。 */
export const DEFAULT_DIRTY_WATCHED_ACCOUNTS = {
  high: ['csb_zhuanxiang_test_yuyun2', 'zlglb_hyyzz_test_hejing01'],
  medium: ['csb_iass_test_chengyueying', 'zlglb_hyyzz_test_zhangruncheng02'],
  low: [],
}

/** main_type → 产品映射（22:25~22:27 需求方逐项拍板，样例 234 条全量核对）。 */
export const DEFAULT_DIRTY_TYPE_PRODUCT_MAP = {
  安全组: '虚拟私有云',
  网络: '虚拟私有云',
  路由器: '虚拟私有云',
  port: '虚拟私有云',
  子网: '虚拟私有云',
  对等连接: '虚拟私有云',
  az_connections: '虚拟私有云',
  共享带宽: '弹性公网IP',
  QOS_POLICER: '弹性公网IP',
  QOS_IP_POLICER: '弹性公网IP',
  独立带宽: '弹性公网IP',
  fip_dummy: '弹性公网IP',
  专线: '云组网',
}

/** 提醒邮件配置（00:46 拍板：落库即发无固定时间，无 sendTime 字段）。 */
export const DEFAULT_DIRTY_REPORT_CONFIG = {
  enabled: false,
  groupIds: [],
  channelId: '',
  includeQuiet: true,
}

/**
 * @typedef {{
 *   enabled: boolean, imapHost: string, imapPort: number, imapUser: string,
 *   imapTls: boolean, imapAuthCode: string, subjectKeyword: string,
 * }} DirtyEmailConfig
 * @typedef {{ poolId: string, group: string, type: string, mainType: string, resid: string,
 *   resname: string, reason: string, userName: string, userId: string,
 *   resourceCreateTime: string, customerName: string, customerId: string,
 *   poolName: string, region: string,
 *   dataDate?: string,
 *   raw: Record<string, unknown> }} DirtyRecordInput
 */

function norm(v) {
  if (v === null || v === undefined) return ''
  return String(v)
}

/**
 * 去重键（12-10 拍板 A′）：pool_id|resid|resname|type 四段规范化拼接。
 * 演进史：7 段（含 reason/资源创建时间/user_id）→ 6 段（去 reason）→ 4 段（再去 user_id/资源创建时间）。
 * 两次剥离依据（28583 行实测 + 跨文件实证）：
 *   - reason：判定描述非资源身份，随巡检波动（VPC_hed3 4 天内「已删除」→「;」）；
 *   - 资源创建时间：21 个 *_create_time 是巡检时点探测快照，跨日一有一空（hed3 实证 ct 有值 vs 空判不同键 → 双行）；
 *   - user_id：510 组漂移全是「空 vs 有值」漏采，真换账号 0 组——零保护价值且有拆行害处。
 * 剥离段的字段级时效合并见 insertDirtyRecords（空不覆盖、有值覆盖）。
 * @param {DirtyRecordInput} input
 */
export function buildDirtyDedupKey(input) {
  return [
    norm(input.poolId),
    norm(input.resid),
    norm(input.resname),
    norm(input.type),
  ].join('|')
}

/**
 * 从 95 列原始行提取"资源创建时间"（21 个 *_create_time 中非空值；多值用 | 连接）。
 * 生产方格式对照：附件表头 user_create_time/user_modify_time 之外全为底层创建时间列。
 * @param {Record<string, unknown>} raw
 */
export function extractResourceCreateTime(raw) {
  const keys = Object.keys(raw).filter((k) => k.endsWith('_create_time') && k !== 'user_create_time' && k !== 'user_modify_time')
  keys.sort()
  const vals = keys.map((k) => (raw[k] === null || raw[k] === undefined ? '' : String(raw[k]))).filter(Boolean)
  return vals.join('|')
}

/** @returns {DirtyEmailConfig} */
export function readDirtyEmailConfig() {
  const parsed = storageRepository.getMeta(META_KEY_DIRTY_EMAIL_CONFIG)
  if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_DIRTY_EMAIL_CONFIG }
  const c = /** @type {Record<string, unknown>} */ (parsed)
  return {
    enabled: c.enabled === true,
    imapHost: typeof c.imapHost === 'string' && c.imapHost ? c.imapHost : DEFAULT_DIRTY_EMAIL_CONFIG.imapHost,
    imapPort: Number(c.imapPort) > 0 ? Number(c.imapPort) : DEFAULT_DIRTY_EMAIL_CONFIG.imapPort,
    imapUser: typeof c.imapUser === 'string' && c.imapUser ? c.imapUser : DEFAULT_DIRTY_EMAIL_CONFIG.imapUser,
    imapTls: c.imapTls !== false,
    imapAuthCode: typeof c.imapAuthCode === 'string' ? c.imapAuthCode : '',
    subjectKeyword: typeof c.subjectKeyword === 'string' && c.subjectKeyword ? c.subjectKeyword : DEFAULT_DIRTY_EMAIL_CONFIG.subjectKeyword,
  }
}

/** @param {DirtyEmailConfig} config */
export function saveDirtyEmailConfig(config) {
  storageRepository.putMeta(META_KEY_DIRTY_EMAIL_CONFIG, { ...config, version: 1, updatedAt: new Date().toISOString() })
}

/** @returns {{ high: string[], medium: string[], low: string[] }} */
export function readDirtyWatchedAccounts() {
  const parsed = storageRepository.getMeta(META_KEY_DIRTY_WATCHED_ACCOUNTS)
  if (!parsed || typeof parsed !== 'object') return cloneWatched(DEFAULT_DIRTY_WATCHED_ACCOUNTS)
  const c = /** @type {Record<string, unknown>} */ (parsed)
  const arr = (v, fallback) => (Array.isArray(v) ? v.map(String) : fallback)
  return {
    high: arr(c.high, DEFAULT_DIRTY_WATCHED_ACCOUNTS.high),
    medium: arr(c.medium, DEFAULT_DIRTY_WATCHED_ACCOUNTS.medium),
    low: arr(c.low, []),
  }
}

function cloneWatched(w) {
  return { high: [...w.high], medium: [...w.medium], low: [...w.low] }
}

/** @param {{ high: string[], medium: string[], low: string[] }} watched */
export function saveDirtyWatchedAccounts(watched) {
  const seen = new Set()
  const uniq = (list) => {
    const out = []
    for (const item of list.map(String)) {
      const key = item.trim()
      if (!key || seen.has(`${key}\u0000`)) continue
      seen.add(`${key}\u0000`)
      out.push(key)
    }
    return out
  }
  storageRepository.putMeta(META_KEY_DIRTY_WATCHED_ACCOUNTS, {
    high: uniq(watched.high),
    medium: uniq(watched.medium),
    low: uniq(watched.low),
    version: 1,
    updatedAt: new Date().toISOString(),
  })
}

/**
 * 解析单账号优先级：高>中>低；只有显式列入某组的账号才标对应级——
 * 三组都未命中 = 无优先级 null（12-12 拍板：取消「兜底低」，未列入≠低）。
 * @param {string} userName
 * @param {{ high: string[], medium: string[], low: string[] }} watched
 * @returns {'high' | 'medium' | 'low' | null}
 */
export function resolveDirtyPriority(userName, watched) {
  const name = norm(userName)
  if (name && watched.high.includes(name)) return 'high'
  if (name && watched.medium.includes(name)) return 'medium'
  if (name && watched.low.includes(name)) return 'low'
  return null
}

/**
 * 读视图关注账号过滤（12-12 拍板方案 1）：所有读通道（列表/统计/详情/导出/提醒邮件）
 * 只呈现关注清单内账号的记录——存量清单外行保留在库但不可见，清单加回账号即恢复显示（可逆）。
 * 写通道过滤器（insertDirtyRecords）拦新入库，本工具拦读出——两侧同一 watched 真源。
 * @param {{ high: string[], medium: string[], low: string[] }} watched
 * @returns {{ sql: string, params: string[] } | null} null = 清单全空（不滤——空清单全隐=清空页面，语义错误）
 */
export function watchedScopeFilter(watched) {
  const all = [...watched.high, ...watched.medium, ...watched.low]
  if (all.length === 0) return null
  return { sql: `user_name IN (${all.map(() => '?').join(',')})`, params: all }
}

/** @returns {Record<string, string>} */
export function readDirtyTypeProductMap() {
  const parsed = storageRepository.getMeta(META_KEY_DIRTY_TYPE_PRODUCT_MAP)
  if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_DIRTY_TYPE_PRODUCT_MAP }
  const out = { ...DEFAULT_DIRTY_TYPE_PRODUCT_MAP }
  const c = /** @type {Record<string, unknown>} */ (parsed)
  for (const [k, v] of Object.entries(c)) {
    if (k === 'version' || k === 'updatedAt') continue
    if (typeof v === 'string' && v) out[k] = v
    else if (v === null || v === '') delete out[k]
  }
  return out
}

/** @param {Record<string, string>} map */
export function saveDirtyTypeProductMap(map) {
  const clean = {}
  for (const [k, v] of Object.entries(map)) {
    if (!k) continue
    if (typeof v === 'string' && v) clean[k] = v
  }
  storageRepository.putMeta(META_KEY_DIRTY_TYPE_PRODUCT_MAP, { ...clean, version: 1, updatedAt: new Date().toISOString() })
}

/**
 * 产品名规范化键（12-17）：查重与空白判定用，不是存储值——存储保留用户原样写法。
 * 规则 = 去首尾空白 + 转小写（中文名不受影响；防「弹性公网IP / 弹性公网ip」裂成两个 tab）。
 * 前端查重必须与此同规则（页面弹窗保存前预检），单一真源在本函数。
 * @param {unknown} name
 */
export function dirtyProductNameKey(name) {
  return String(name ?? '').trim().toLowerCase()
}

/**
 * 映射表写入前校验（防缺陷规则 26：接受自由文本的端点，服务端必须有校验）。
 * 返回违规说明数组；空数组 = 通过。不修改入参。
 *  - 产品名去空白后不得为空；
 *  - 产品名规范化后不得重复（仅大小写/首尾空白不同的两个名字会被判为同一产品）。
 * @param {Record<string, string>} map
 * @returns {string[]}
 */
export function validateDirtyTypeProductMap(map) {
  const errors = []
  const seen = new Map()
  for (const [type, product] of Object.entries(map)) {
    const trimmed = String(product ?? '').trim()
    if (!trimmed) {
      errors.push(`资源类型「${type}」的产品名不能为空`)
      continue
    }
    const key = dirtyProductNameKey(trimmed)
    const first = seen.get(key)
    if (first === undefined) {
      seen.set(key, type)
    } else if (first !== type) {
      errors.push(`产品名重复：「${type}」与「${first}」的产品名「${trimmed}」与「${map[first]}」只差大小写或首尾空白，请统一写法`)
    }
  }
  return errors
}

/**
 * 实际数据里出现过、但映射表里没有的 main_type（供「产品映射」弹窗列出待归类项）。
 * 与列表同口径：只统计清单内（关注账号范围内）的记录，清单外账号的类型不提示——
 * 否则用户按提示归类后在「其他」tab 仍看不到对应记录。按出现条数降序。
 * @returns {{ type: string, count: number }[]}
 */
export function listUnmappedDirtyTypes() {
  const db = getDb()
  const map = readDirtyTypeProductMap()
  const scope = watchedScopeFilter(readDirtyWatchedAccounts())
  const rows = db.prepare(
    `SELECT main_type, COUNT(*) AS cnt FROM competitor_dirty_records${scope ? ' WHERE ' + scope.sql : ''} GROUP BY main_type`,
  ).all(...(scope ? scope.params : []))
  const out = []
  for (const r of rows) {
    const type = norm(r.main_type)
    if (!type || map[type]) continue
    out.push({ type, count: Number(r.cnt) || 0 })
  }
  out.sort((a, b) => b.count - a.count)
  return out
}

/**
 * main_type → 产品；未映射进"其他"兜底 tab（不静默丢）。
 * @param {string} mainType
 * @param {Record<string, string>} map
 */
export function resolveDirtyProduct(mainType, map) {
  const key = norm(mainType)
  return map[key] || '其他'
}

/** @returns {{ enabled: boolean, groupIds: string[], channelId: string, includeQuiet: boolean }} */
export function readDirtyReportConfig() {
  const parsed = storageRepository.getMeta(META_KEY_DIRTY_REPORT_CONFIG)
  if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_DIRTY_REPORT_CONFIG }
  const c = /** @type {Record<string, unknown>} */ (parsed)
  return {
    enabled: c.enabled === true,
    groupIds: Array.isArray(c.groupIds) ? c.groupIds.map(String) : [],
    channelId: typeof c.channelId === 'string' ? c.channelId : '',
    includeQuiet: c.includeQuiet !== false,
  }
}

/** @param {{ enabled: boolean, groupIds: string[], channelId: string, includeQuiet: boolean }} config */
export function saveDirtyReportConfig(config) {
  storageRepository.putMeta(META_KEY_DIRTY_REPORT_CONFIG, {
    enabled: config.enabled === true,
    groupIds: Array.isArray(config.groupIds) ? config.groupIds.map(String) : [],
    channelId: String(config.channelId || ''),
    includeQuiet: config.includeQuiet !== false,
    version: 1,
    updatedAt: new Date().toISOString(),
  })
}

/**
 * reason 空值判定（12-10 拍板「纯分号=无原因」推广到合并语义）：null/''/纯分号（半全角）均视为无值。
 * @param {unknown} v
 */
function isBlankReason(v) {
  const s = v === null || v === undefined ? '' : String(v).trim()
  return s === '' || /^[;；]+$/.test(s)
}

/**
 * 导入一批记录（邮件附件/手动上传共用同一链路，设计 §3.3）。
 * 去重：INSERT OR IGNORE(dedup_key)；命中已有行 → 字段级时效合并（12-10 拍板 A′）：
 *   reason / resource_create_time / user_id+user_name 三组「空不覆盖、有值覆盖」——
 *   键剥离的三段是巡检时点快照，会漂移（hed3 实证 ct 一有一空、user_id 510 组空值漏采），
 *   新有值 = 更新巡检判定（旧空值被补上）；新空值不冲掉已有值（`;` 不覆盖「已删除」）。
 *   raw_json 不更新（保首次导入档案）。返回 { inserted, skipped, merged, dedupKeys }。
 * @param {DirtyRecordInput[]} inputs
 * @param {{ pushedAt?: string, emailDate?: string, trigger?: string,
 *           dataDate?: string,
 *           watched?: { high: string[], medium: string[], low: string[] },
 *           filterByWatched?: boolean }} meta
 * dataDate（12-17 拍板）：本批数据所属日期（YYYY-MM-DD）——复现按天计数的依据是数据日期而非拉取时刻，
 *   补拉前一天 / 隔天补导不会把日子算到拉取当天；缺省回退 pushedAt 本地日期。单行 input.dataDate 优先。
 * filterByWatched（12-12 拍板 A+回显）：默认 true——关注清单外账号记录不入库（白名单语义），
 * 被过滤计数与账号名单随返回值回显（不静默）；显式传 false 关闭过滤。
 */
export function insertDirtyRecords(inputs, meta = {}) {
  const db = getDb()
  const pushedAt = meta.pushedAt || new Date().toISOString()
  const emailDate = meta.emailDate || ''
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO competitor_dirty_records
      (dedup_key, pool_id, "group", type, main_type, resid, resname, reason,
       user_name, user_id, user_create_time, resource_create_time,
       customer_name, customer_id, pool_name, region,
       status, pushed_at, email_date, raw_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
  `)
  const updStmt = db.prepare(`
    UPDATE competitor_dirty_records SET
      reason = ?,
      resource_create_time = ?,
      user_id = ?,
      user_name = ?
    WHERE id = ?
  `)
  const rowStmt = db.prepare('SELECT id, status, reason, resource_create_time, user_id, user_name, recurring, recurring_count, recurring_last_seen_at FROM competitor_dirty_records WHERE dedup_key = ?')
  // 复现警示（12-17 拍板）：「已清理」行在后续拉取/导入中再次出现 = 疑似清理不彻底 → 打标。
  // status 不改判（不可改判状态机不变），复现是叠加其上的独立警示；D7 按 last_seen 本地日期去重，
  // 同一天多次拉取只计 1 次（防次数虚高）。
  const recurStmt = db.prepare(`
    UPDATE competitor_dirty_records
    SET recurring = 1, recurring_count = ?, recurring_last_seen_at = ?
    WHERE id = ?
  `)
  /** 字段级时效合并（12-10 拍板）：新空 → 保旧（空不覆盖）；新有值 → 覆盖（含新旧都有值：最新巡检判定为准） */
  const pick = (oldVal, newVal, isBlank) => (isBlank(newVal) ? oldVal : newVal)
  const isBlankPlain = (v) => String(v ?? '').trim() === ''
  // 关注账号过滤器（12-12 拍板 A+回显）：清单外账号记录不入库（白名单语义）；
  // 被过滤行计数 + 清单外账号名单回显（不静默——上游新账号发数据可见，手动补清单可恢复）。
  const watched = meta.watched || readDirtyWatchedAccounts()
  const allowNames = new Set([...watched.high, ...watched.medium, ...watched.low])
  const filterEnabled = meta.filterByWatched !== false
  let filtered = 0
  const filteredAccounts = new Map() // user_name → 行数
  const acceptedInputs = []
  if (filterEnabled) {
    for (const input of inputs) {
      const name = norm(input.userName)
      if (name && !allowNames.has(name)) {
        filtered += 1
        filteredAccounts.set(name, (filteredAccounts.get(name) || 0) + 1)
        continue
      }
      acceptedInputs.push(input)
    }
  } else {
    acceptedInputs.push(...inputs)
  }
  const filteredAccountList = [...filteredAccounts.entries()].map(([account, count]) => ({ account, count }))
  inputs = acceptedInputs
  let inserted = 0
  let skipped = 0
  let merged = 0
  let recurring = 0
  const recurringKeys = []
  const dedupKeys = []
  for (const input of inputs) {
    const dedupKey = buildDirtyDedupKey(input)
    dedupKeys.push(dedupKey)
    const raw = input.raw || {}
    const info = stmt.run(
      dedupKey,
      norm(input.poolId),
      norm(input.group),
      norm(input.type),
      norm(input.mainType),
      norm(input.resid),
      norm(input.resname),
      norm(input.reason),
      norm(input.userName),
      norm(input.userId),
      raw.user_create_time === null || raw.user_create_time === undefined ? '' : String(raw.user_create_time),
      norm(input.resourceCreateTime),
      norm(input.customerName),
      norm(input.customerId),
      norm(input.poolName),
      norm(input.region),
      pushedAt,
      emailDate,
      JSON.stringify(raw),
    )
    if (info.changes > 0) { inserted += 1; continue }
    // 命中已有行：字段级时效合并（空不覆盖、有值覆盖）
    const row = rowStmt.get(dedupKey)
    if (!row) { skipped += 1; continue }
    // ★ 复现警示（12-17 拍板）：已清理行再次出现 → 打标（按天去重），不做字段合并、不改判
    if (row.status === 'cleaned') {
      // 按天计数依据 = 数据日期（12-17 拍板）：单行 input.dataDate（xlsx check_date）> 批级 meta.dataDate
      // （邮件接收日）> 拉取时刻。三者都是本地日历日串，直接比较，不经 Date 往返。
      const dataDay = normalizeDirtyDataDate(input.dataDate)
        || normalizeDirtyDataDate(meta.dataDate)
        || localDateStr(new Date(pushedAt))
      // 已存的「上次复现日期」：新规则为 YYYY-MM-DD；旧规则为拉取时刻 ISO——归一化后只读兼容
      const seenDay = normalizeDirtyDataDate(row.recurring_last_seen_at)
      if (seenDay !== dataDay) {
        recurStmt.run(Number(row.recurring_count) + 1, dataDay, row.id)
      } else if (!row.recurring) {
        // 同一天已计过但标签已被「确认已清理」清除 → 重新打标（天数不重复累计）
        recurStmt.run(Number(row.recurring_count), dataDay, row.id)
      }
      recurring += 1
      recurringKeys.push(dedupKey)
      skipped += 1
      continue
    }
    const nextReason = pick(row.reason, norm(input.reason), isBlankReason)
    const nextCt = pick(row.resource_create_time, norm(input.resourceCreateTime), isBlankPlain)
    const nextUserId = pick(row.user_id, norm(input.userId), isBlankPlain)
    const nextUserName = pick(row.user_name, norm(input.userName), isBlankPlain)
    if (
      String(nextReason) !== String(row.reason ?? '') ||
      String(nextCt) !== String(row.resource_create_time ?? '') ||
      String(nextUserId) !== String(row.user_id ?? '') ||
      String(nextUserName) !== String(row.user_name ?? '')
    ) {
      updStmt.run(nextReason, nextCt, nextUserId, nextUserName, row.id)
      merged += 1
    }
    skipped += 1
  }
  return { inserted, skipped, merged, recurring, recurringKeys, filtered, filteredAccounts: filteredAccountList, total: inputs.length + filtered, dedupKeys }
}

/**
 * 列表查询：产品 tab 筛选（映射驱动）+ 状态/优先级筛选 + 复合搜索（模糊 LIKE）+ 优先级排序 + pushed_at 降序分页。
 * 优先级动态计算（关注账号配置实时），SQL 内 CASE 排序后内存补 priority 字段。
 * priority 与搜索条件一律落 SQL WHERE（先过滤后分页——分页后内存过滤会让 total 虚高、每页条数不齐）。
 * @param {{ product?: string, status?: string, page?: number, pageSize?: number, recurring?: string | number | boolean,
 *           watched?: { high: string[], medium: string[], low: string[] },
 *           typeProductMap?: Record<string, string>, priority?: string,
 *           search?: { type?: string, resid?: string, userName?: string } }} options
 */
export function listDirtyRecords(options = {}) {
  const db = getDb()
  const watched = options.watched || readDirtyWatchedAccounts()
  const map = options.typeProductMap || readDirtyTypeProductMap()
  const page = Math.max(1, Number(options.page) || 1)
  const pageSize = Math.min(200, Math.max(1, Number(options.pageSize) || 20))

  const params = []
  /** @type {string[]} */
  const where = []
  // 读视图关注账号过滤（12-12 方案 1）：存量清单外行不可见（库保留可逆）
  const scope = watchedScopeFilter(watched)
  if (scope) { where.push(scope.sql); params.push(...scope.params) }
  if (options.product && options.product !== '全部') {
    if (options.product === '其他') {
      // "其他"兜底 tab = 未映射的 main_type（map 反查拿不到——map 里只有已映射键，
      // 必须用 NOT IN 反选，否则未映射数据被 1=0 静默隐藏，违反设计"不静默丢"承诺）
      const mappedTypes = Object.keys(map)
      where.push(mappedTypes.length > 0 ? `main_type NOT IN (${mappedTypes.map(() => '?').join(',')})` : '1 = 1')
      params.push(...mappedTypes)
    } else {
      const mainTypes = Object.keys(map).filter((k) => resolveDirtyProduct(k, map) === options.product)
      where.push(mainTypes.length > 0 ? `main_type IN (${mainTypes.map(() => '?').join(',')})` : '1 = 0')
      params.push(...mainTypes)
    }
  }
  // 五态筛选（12-09）：unassessed=待评估（pending+未评估）、included=待清理（pending+已纳入）；
  // 旧四态码仍直收（ignored/cleaned/uncleanable；pending 向后兼容 = 两种 pending 全收）
  if (options.status && options.status !== 'pending' && DIRTY_STATUS_VALUES.includes(options.status)) {
    where.push('status = ?')
    params.push(options.status)
  } else if (options.status === 'unassessed') {
    where.push("status = 'pending' AND (assess_decision IS NULL OR assess_decision = '')")
  } else if (options.status === 'included') {
    where.push("status = 'pending' AND assess_decision = 'include'")
  } else if (options.status === 'pending') {
    where.push("status = 'pending'")
  }
  // 优先级筛选落 SQL：高/中/低 = 关注账号显式匹配（12-12 拍板：低也只认低组名单，
  // 取消「未列入兜底低」——三组都未命中 = 无优先级，进列表但不属任何优先级筛选项）
  // 复现筛选（12-17）：recurring=1 → 只看带复现警示的已清理行（邮件深链 / 页面筛选入口）
  if (options.recurring === '1' || options.recurring === 1 || options.recurring === true) {
    where.push('recurring = 1')
  }
  if (options.priority === 'high' || options.priority === 'medium' || options.priority === 'low') {
    const list = watched[options.priority]
    if (list.length > 0) {
      where.push(`user_name IN (${list.map(() => '?').join(',')})`)
      params.push(...list)
    } else {
      where.push('1 = 0') // 空名单：无该优先级记录，语义正确（非静默丢）
    }
  }
  // 复合搜索（模糊 LIKE，先例 patrolQuery requestId 形态）
  const s = options.search || {}
  if (s.type) { where.push('type LIKE ?'); params.push(`%${s.type}%`) }
  if (s.resid) { where.push('resid LIKE ?'); params.push(`%${s.resid}%`) }
  if (s.userName) { where.push('user_name LIKE ?'); params.push(`%${s.userName}%`) }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  const highList = watched.high
  const mediumList = watched.medium
  const lowList = watched.low
  // 排序：高>中>低>未标记（12-12：三组未命中=无优先级，排最后——不再兜底低）
  const prioCase =
    `CASE WHEN user_name IN (${highList.map(() => '?').join(',') || "''"}) THEN 0 ` +
    `WHEN user_name IN (${mediumList.map(() => '?').join(',') || "''"}) THEN 1 ` +
    `WHEN user_name IN (${lowList.map(() => '?').join(',') || "''"}) THEN 2 ELSE 3 END`
  const prioParams = [...highList, ...mediumList, ...lowList]

  const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM competitor_dirty_records ${whereSql}`).get(...params)
  const rows = db
    .prepare(
      `SELECT id, pool_id, "group", type, main_type, resid, resname, reason, user_name, user_id,
              pool_name, region, resource_create_time, status, status_updated_by, status_updated_at, status_note,
              assess_decision, assess_note, assess_by, assess_at, pushed_at, email_date,
              recurring, recurring_count, recurring_last_seen_at, recurring_confirmed_by, recurring_confirmed_at
       FROM competitor_dirty_records ${whereSql}
       ORDER BY ${prioCase}, pushed_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, ...prioParams, pageSize, (page - 1) * pageSize)

  const items = rows.map((r) => ({
    ...r,
    priority: resolveDirtyPriority(r.user_name, watched),
    product: resolveDirtyProduct(r.main_type, map),
  }))
  return { items, total: /** @type {{ n: number }} */ (totalRow).n, page, pageSize }
}

/**
 * 统计聚合（页面统计卡片与提醒邮件同源同口径，设计 §7.2"数字同源"）。
 * 返回按产品分组的五态计数 + 今日新增 + 高/中分项（product × priority × status 维度）。
 * @param {{ watched?: { high: string[], medium: string[], low: string[] },
 *           typeProductMap?: Record<string, string> }} options
 */
export function buildDirtyStats(options = {}) {
  const db = getDb()
  const watched = options.watched || readDirtyWatchedAccounts()
  const map = options.typeProductMap || readDirtyTypeProductMap()
  const todayLocal = localDateStr(new Date())

  const rows = (() => {
    // 读视图关注账号过滤（12-12 方案 1）：统计卡片/提醒邮件同口径只算清单内账号
    const scope = watchedScopeFilter(watched)
    const sql = `SELECT main_type, user_name, status, assess_decision, pushed_at, recurring FROM competitor_dirty_records${scope ? ' WHERE ' + scope.sql : ''}`
    return scope ? db.prepare(sql).all(...scope.params) : db.prepare(sql).all()
  })()
  /** @type {Record<string, Record<string, number>>} product → status → count */
  const byProduct = {}
  /** @type {Record<string, number>} 今日新增（按产品） */
  const todayNewByProduct = {}
  /** @type {Record<string, { high: number, medium: number }>} 产品 → 高/中待处理 */
  const pendingPriorityByProduct = {}
  /** @type {Record<string, Record<string, number>>} priority → status → count（点名表用） */
  const byPriorityStatus = {}
  /** @type {Record<string, number>} priority → 账号 → 今日新增 */
  const todayNewPriority = { high: 0, medium: 0, low: 0 }
  /** @type {Record<string, Record<string, number>>} priority → {账号: 待处理数}（点名表） */
  const namedByPriority = { high: {}, medium: {}, low: {} }
  /** 复现警示（12-17）：recurring=1 的行数（总数 + 按产品），邮件警示块与页面同源 */
  let recurringTotal = 0
  /** @type {Record<string, number>} product → 复现数 */
  const recurringByProduct = {}

  let total = 0
  let todayNew = 0
  /** 五态计数（12-09）：pending 拆 unassessed（待评估）/included（待清理），三终态不变 */
  const statusTotal = { unassessed: 0, included: 0, ignored: 0, cleaned: 0, uncleanable: 0 }

  for (const r of rows) {
    const product = resolveDirtyProduct(r.main_type, map)
    const priority = resolveDirtyPriority(r.user_name, watched)
    const raw = String(r.status || 'pending')
    // pending 行按评估段细分；旧库无 assess 列值（NULL/''）= 待评估
    const status = raw === 'pending'
      ? (r.assess_decision === 'include' ? 'included' : 'unassessed')
      : raw

    byProduct[product] = byProduct[product] || { unassessed: 0, included: 0, ignored: 0, cleaned: 0, uncleanable: 0 }
    byProduct[product][status] = (byProduct[product][status] || 0) + 1
    total += 1
    statusTotal[status] = (statusTotal[status] || 0) + 1
    if (Number(r.recurring) === 1) {
      recurringTotal += 1
      recurringByProduct[product] = (recurringByProduct[product] || 0) + 1
    }

    const isToday = String(r.pushed_at || '').slice(0, 10) === todayLocal
    if (isToday) {
      todayNew += 1
      todayNewByProduct[product] = (todayNewByProduct[product] || 0) + 1
      todayNewPriority[priority] = (todayNewPriority[priority] || 0) + 1
    }
    // 两种待处理阶段（待评估/待清理）都进优先级点名统计
    if (status === 'unassessed' || status === 'included') {
      pendingPriorityByProduct[product] = pendingPriorityByProduct[product] || { high: 0, medium: 0 }
      if (priority === 'high' || priority === 'medium') {
        pendingPriorityByProduct[product][priority] += 1
      }
      byPriorityStatus[priority] = byPriorityStatus[priority] || { unassessed: 0, included: 0, ignored: 0, cleaned: 0, uncleanable: 0 }
      byPriorityStatus[priority][status] += 1
      if (priority === 'high' || priority === 'medium') {
        namedByPriority[priority][String(r.user_name || '')] = (namedByPriority[priority][String(r.user_name || '')] || 0) + 1
      }
    }
  }

  return {
    total,
    todayNew,
    todayNewPriority,
    statusTotal,
    byProduct,
    todayNewByProduct,
    pendingPriorityByProduct,
    byPriorityStatus,
    namedByPriority,
    recurringTotal,
    recurringByProduct,
  }
}

/**
 * 详情（raw_json 全量 + 动态 priority/product）。
 * @param {number} id
 */
export function getDirtyRecord(id) {
  const db = getDb()
  const row = db.prepare(`SELECT * FROM competitor_dirty_records WHERE id = ?`).get(id)
  if (!row) return null
  const watched = readDirtyWatchedAccounts()
  const map = readDirtyTypeProductMap()
  // 读视图关注账号过滤（12-12 方案 1）：清单外行详情不可见（与列表一致，防深链直读）
  const scope = watchedScopeFilter(watched)
  if (scope && !scope.params.includes(String(row.user_name || ''))) return null
  let raw = {}
  try {
    raw = JSON.parse(String(row.raw_json || '{}'))
  } catch {
    raw = {}
  }
  return {
    ...row,
    raw,
    priority: resolveDirtyPriority(row.user_name, watched),
    product: resolveDirtyProduct(row.main_type, map),
  }
}

/**
 * 评估提交（12-09 五态流程：pending+未评估才可评估；ignore 必填校验在路由层）。
 * include → status 仍 pending（待清理）；ignore → status=ignored（终态）。
 * @param {number} id
 * @param {{ decision: 'include' | 'ignore', note?: string }} assess
 * @param {string} username
 */
export function markDirtyRecordAssess(id, assess, username) {
  const db = getDb()
  const now = new Date().toISOString()
  const note = String(assess.note || '').trim()
  if (assess.decision === 'ignore') {
    const info = db
      .prepare(
        `UPDATE competitor_dirty_records
         SET assess_decision = 'ignore', assess_note = ?, assess_by = ?, assess_at = ?,
             status = 'ignored', status_updated_by = ?, status_updated_at = ?
         WHERE id = ? AND status = 'pending' AND (assess_decision IS NULL OR assess_decision = '')`,
      )
      .run(note, String(username || ''), now, String(username || ''), now, id)
    return info.changes > 0 ? { id, status: 'ignored', decision: 'ignore' } : null
  }
  // include：保持 pending，进入「待清理」阶段
  const info = db
    .prepare(
      `UPDATE competitor_dirty_records
       SET assess_decision = 'include', assess_note = ?, assess_by = ?, assess_at = ?
       WHERE id = ? AND status = 'pending' AND (assess_decision IS NULL OR assess_decision = '')`,
    )
    .run(note, String(username || ''), now, id)
  return info.changes > 0 ? { id, status: 'pending', decision: 'include' } : null
}

/**
 * 评估回传导入（12-09 BCOP 场景）：xlsx 行 → dedup_key 匹配 → 只写评估层。
 * 防改判：仅更新 status=pending 且未评估的行；已评估/已有结果/无匹配一律跳过并计数。
 * 值归一由路由层注入（同义措辞宽容归一；结果层值 rejected）。
 * @param {import('./dirtyDataEmailIngestion.js').DirtyRecordInput[]} inputs parseDirtyXlsx 产物
 * @param {{ normValue: (v: unknown) => 'include' | 'ignore' | '' | null,
 *           noteValue: (raw: Record<string, unknown>, cellValue: unknown) => string, importedBy: string }} ctx
 */
export function applyDirtyAssessImport(inputs, ctx) {
  const db = getDb()
  const now = new Date().toISOString()
  const stmtRow = db.prepare('SELECT id, status, assess_decision FROM competitor_dirty_records WHERE dedup_key = ?')
  const stmtInclude = db.prepare(
    `UPDATE competitor_dirty_records
     SET assess_decision = 'include', assess_note = ?, assess_by = ?, assess_at = ?
     WHERE id = ? AND status = 'pending' AND (assess_decision IS NULL OR assess_decision = '')`,
  )
  const stmtIgnore = db.prepare(
    `UPDATE competitor_dirty_records
     SET assess_decision = 'ignore', assess_note = ?, assess_by = ?, assess_at = ?,
         status = 'ignored', status_updated_by = ?, status_updated_at = ?
     WHERE id = ? AND status = 'pending' AND (assess_decision IS NULL OR assess_decision = '')`,
  )
  let updated = 0
  let skipped = 0
  let rejected = 0
  let unmatched = 0
  let empty = 0
  /** @type {Array<{ resid: string, value: string, reason: string }>} */
  const rejectedList = []

  /**
   * 状态列值 → 目标动作（12-10 拍板导出闭环）：
   * 待评估/待处理/空 → 无信息不动；待清理 → 仅评估段；不予清理 → 评估出口即终态；
   * 已清理/无法清理 → 两段一次写全（未评估行）/结果类（待清理行）。
   */
  const parseStatusCell = (v) => {
    const s = String(v ?? '').trim()
    if (!s || s === '待评估' || s === '待处理') return { kind: 'none' }
    if (s === '待清理') return { kind: 'assess', decision: 'include' }
    if (s === '不予清理') return { kind: 'assess', decision: 'ignore' }
    if (s === '已清理') return { kind: 'result', decision: 'include', status: 'cleaned' }
    if (s === '无法清理') return { kind: 'result', decision: 'include', status: 'uncleanable' }
    return null
  }

  for (const input of inputs) {
    const raw = /** @type {Record<string, unknown>} */ (input.raw || {})
    // 状态列优先（导出闭环新路，12-10 拍板）：值在五态集内才走新路
    const statusCell = raw['状态'] !== null && raw['状态'] !== undefined ? String(raw['状态']).trim() : ''
    const parsed = statusCell ? parseStatusCell(statusCell) : null
    const dedupKey = buildDirtyDedupKey(input)

    if (parsed && parsed.kind !== 'none') {
      // ===== 新路：状态列驱动 =====
      const row = /** @type {{ id: number, status: string, assess_decision: string | null } | undefined} */ (stmtRow.get(dedupKey))
      if (!row) { unmatched += 1; continue }
      if (row.status !== 'pending') { skipped += 1; continue } // 终态行：导入不得翻案（页面同款，reset 是 admin 唯一回边）
      const already = row.assess_decision !== null && row.assess_decision !== ''
      if (parsed.kind === 'assess' && already) { skipped += 1; continue } // 待清理行收评估类 → 防改判跳过
      const noteText = ctx.noteValue(raw, statusCell)
      if (parsed.kind === 'result') {
        // 已清理/无法清理：未评估行两段一次写全（先评估后结果）；待清理行只补结果段
        const stmtResultFull = db.prepare(
          `UPDATE competitor_dirty_records
           SET assess_decision = 'include', assess_note = CASE WHEN (assess_note IS NULL OR assess_note = '') THEN ? ELSE assess_note END,
               assess_by = ?, assess_at = ?,
               status = ?, status_updated_by = ?, status_updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        )
        const info = stmtResultFull.run(noteText, ctx.importedBy, now, parsed.status, ctx.importedBy, now, row.id)
        if (info.changes > 0) updated += 1
        else skipped += 1
      } else {
        // 待清理/不予清理：评估段写入（未评估行才可到这——已评估在上面防改判拦截）
        const info = parsed.decision === 'ignore'
          ? stmtIgnore.run(noteText, ctx.importedBy, now, ctx.importedBy, now, row.id)
          : stmtInclude.run(noteText, ctx.importedBy, now, row.id)
        if (info.changes > 0) updated += 1
        else skipped += 1
      }
      continue
    }
    if (parsed && parsed.kind === 'none') { empty += 1; continue } // 状态列=待评估/待处理 → 无信息不动

    // ===== 老路（12-09 BCOP 形态，一行不动）：是否清理同义列 =====
    let cellValue = null
    for (const k of ['是否清理', '清理状态', '是否纳入清理', '评估结论', '是否需要清理']) {
      if (raw[k] !== null && raw[k] !== undefined && String(raw[k]).trim() !== '') {
        cellValue = raw[k]
        break
      }
    }
    if (cellValue === null) { empty += 1; continue } // 没填评估列 → 跳过
    const decision = ctx.normValue(cellValue)
    if (decision === null) {
      rejected += 1
      if (rejectedList.length < 50) {
        rejectedList.push({ resid: String(input.resid || ''), value: String(cellValue).slice(0, 40), reason: '值无法识别（结果反馈请在页面操作）' })
      }
      continue
    }
    if (decision === '') { empty += 1; continue } // 空白 → 跳过
    const row = /** @type {{ id: number, status: string, assess_decision: string | null } | undefined} */ (stmtRow.get(dedupKey))
    if (!row) { unmatched += 1; continue }
    if (row.status !== 'pending' || (row.assess_decision !== null && row.assess_decision !== '')) {
      skipped += 1 // 已评估或已有结果 → 防改判跳过
      continue
    }
    const note = ctx.noteValue(raw, cellValue)
    const info = decision === 'ignore'
      ? stmtIgnore.run(note, ctx.importedBy, now, ctx.importedBy, now, row.id)
      : stmtInclude.run(note, ctx.importedBy, now, row.id)
    if (info.changes > 0) updated += 1
    else skipped += 1
  }
  return { updated, skipped, rejected, unmatched, empty, total: inputs.length, rejectedList }
}

/**
 * 处理反馈（不可改判状态机：status≠pending → 返回 null 由路由层转 409）。
 * 12-09 五态流程前置：必须已评估纳入（assess_decision=include）才可反馈结果。
 * @param {number} id
 * @param {'ignored' | 'cleaned' | 'uncleanable'} status
 * @param {string} username
 * @param {{ note?: string }} [meta]
 */
export function markDirtyRecordStatus(id, status, username, meta = {}) {
  const db = getDb()
  if (!DIRTY_STATUS_VALUES.includes(status) || status === 'pending') return null
  const note = String(meta.note || '').trim()
  const info = db
    .prepare(
      `UPDATE competitor_dirty_records
       SET status = ?, status_updated_by = ?, status_updated_at = ?, status_note = ?
       WHERE id = ? AND status = 'pending' AND assess_decision = 'include'`,
    )
    .run(status, String(username || ''), new Date().toISOString(), note, id)
  return info.changes > 0 ? { id, status } : null
}

/**
 * 导出取数（12-10 拍板）：按产品全量取行（绕过分页；product 缺省=全部），
 * 返回 raw_json 真源 + 直列投影（status/assess/priority 同页面 tab 五态）。
 * 导出表列序与值域唯一真源 = EXPORT_DIRTY_COLUMNS。
 */

/** 导入表 95 列原序（是否清理已剔除——状态列承载其信息；12-10 用户拍板「语义重复」）。 */
export const DIRTY_RAW_COLUMN_ORDER = [
  'pool_id', 'group', 'type', 'resid', 'main_type', 'main_resid', 'parent_type', 'parent_resid',
  'check_time', 'check_date', 'min_check_date', 'resname', 'op_name', 'user_id', 'is_user_deleted',
  'customer_id', 'tenant_id', 'is_correct', 'is_field_correct', 'reason', 'extra',
  'is_bcop_openstack', 'is_bcop_openstack_deleted',
  'is_sc_core', 'is_sc_core_bell', 'is_sc_core_tianchi',
  'is_sc_ns', 'is_sc_ns_bell', 'is_sc_ns_tianchi',
  'is_sc_acc', 'is_sc_fcc', 'is_sc_fcc_bell', 'is_sc_fcc_nat',
  'is_neutron_bell', 'neutron_az_bell', 'is_neutron_ruijie', 'neutron_az_ruijie',
  'is_neutron_tianchi', 'neutron_az_tianchi',
  'is_nat', 'is_nfv', 'is_nfv_vpn', 'is_dedicatedconnection', 'is_tr',
  'is_bcop_openstack_used', 'is_sc_core_used', 'is_sc_core_bell_used', 'is_sc_core_tianchi_used',
  'is_sc_ns_used', 'is_sc_ns_bell_used', 'is_sc_ns_tianchi_used', 'is_sc_acc_used',
  'is_sc_fcc_used', 'is_sc_fcc_bell_used', 'is_sc_fcc_nat_used',
  'is_neutron_bell_used', 'is_neutron_ruijie_used', 'is_neutron_tianchi_used',
  'is_nat_used', 'is_nfv_used', 'is_nfv_vpn_used', 'is_dedicatedconnection_used', 'is_tr_used',
  'is_customer', 'user_name', 'customer_name', 'customer_level', 'cust_tag', 'user_mark',
  'user_create_time', 'user_modify_time',
  'bcop_openstack_create_time', 'sc_core_create_time', 'sc_core_bell_create_time', 'sc_core_tianchi_create_time',
  'sc_ns_create_time', 'sc_ns_bell_create_time', 'sc_ns_tianchi_create_time',
  'sc_acc_create_time', 'sc_fcc_create_time', 'sc_fcc_bell_create_time', 'sc_fcc_nat_create_time',
  'neutron_bell_create_time', 'neutron_ruijie_create_time', 'neutron_tianchi_create_time',
  'nat_create_time', 'nfv_create_time', 'nfv_vpn_create_time', 'dedicatedconnection_create_time', 'tr_create_time',
  'is_zy_device_used', 'is_zy_device', 'zy_device_create_time',
  'pool_name', 'region',
]

export const EXPORT_DIRTY_COLUMNS = ['优先级', '状态', ...DIRTY_RAW_COLUMN_ORDER]

/** 优先级导出映射（英文码→中文，与页面 PRIORITY_META label 同词）。 */
// null = 未标记（12-12：三组未命中不再兜底低——只有列入低组的账号才标低）
export const PRIORITY_EXPORT_LABEL = { high: '高', medium: '中', low: '低', null: '未标记' }

/** 记录 → 五态中文标签（导出状态列值域，与页面 STATUS_META 同词；dirtyPhase 同投影）。 */
export function dirtyPhaseLabel(r) {
  const s = String(r?.status || 'pending')
  if (s === 'pending' && r?.assess_decision === 'include') return '待清理'
  if (s === 'pending') return r?.assess_decision ? '不予清理' : '待评估'
  if (s === 'ignored') return '不予清理'
  if (s === 'cleaned') return '已清理'
  if (s === 'uncleanable') return '无法清理'
  return '待处理'
}

/**
 * 导出行集：按产品全量（12-10 拍板 a：忽略状态/搜索筛选）。
 * @param {{ product?: string, watched?: { high: string[], medium: string[], low: string[] },
 *           typeProductMap?: Record<string, string> }} options
 * @returns {Array<{ row: Array<string | number>, phase: string, priority: string }>}
 */
export function listDirtyExportRows(options = {}) {
  const db = getDb()
  const watched = options.watched || readDirtyWatchedAccounts()
  const map = options.typeProductMap || readDirtyTypeProductMap()
  const where = []
  const params = []
  // 读视图关注账号过滤（12-12 方案 1）：导出与列表同口径，清单外行不出导出表
  const scope = watchedScopeFilter(watched)
  if (scope) { where.push(scope.sql); params.push(...scope.params) }
  if (options.product && options.product !== '全部') {
    if (options.product === '其他') {
      const mappedTypes = Object.keys(map)
      where.push(mappedTypes.length > 0 ? `main_type NOT IN (${mappedTypes.map(() => '?').join(',')})` : '1 = 1')
      params.push(...mappedTypes)
    } else {
      const mainTypes = Object.keys(map).filter((k) => resolveDirtyProduct(k, map) === options.product)
      where.push(mainTypes.length > 0 ? `main_type IN (${mainTypes.map(() => '?').join(',')})` : '1 = 0')
      params.push(...mainTypes)
    }
  }
  const rows = db
    .prepare(`SELECT id, main_type, user_name, status, assess_decision, raw_json FROM competitor_dirty_records ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id`)
    .all(...params)
  return rows.map((r) => {
    let raw = {}
    try { raw = r.raw_json ? JSON.parse(r.raw_json) : {} } catch { raw = {} }
    return {
      raw,
      phase: dirtyPhaseLabel(r),
      priority: resolveDirtyPriority(r.user_name, watched),
    }
  })
}

/**
 * 复现明细（12-17）：全部 recurring=1 的行（经关注账号过滤），供提醒邮件警示明细表。
 * 按复现次数降序、最近复现时间降序——次数多的排前面。
 * @param {{ watched?: { high: string[], medium: string[], low: string[] }, typeProductMap?: Record<string, string> }} [options]
 */
export function listRecurringDirtyRecords(options = {}) {
  const db = getDb()
  const watched = options.watched || readDirtyWatchedAccounts()
  const map = options.typeProductMap || readDirtyTypeProductMap()
  const scope = watchedScopeFilter(watched)
  // 双条件：关注账号范围内 + 带复现警示（与 stats.recurringTotal 同口径）
  const conds = ['recurring = 1']
  /** @type {string[]} */
  const params = []
  if (scope) { conds.push(scope.sql); params.push(...scope.params) }
  const sql = `SELECT id, pool_id, "group", type, main_type, resid, resname, reason, user_name, user_id,
              pool_name, region, status, status_updated_by, status_updated_at,
              recurring, recurring_count, recurring_last_seen_at
       FROM competitor_dirty_records WHERE ${conds.join(' AND ')}
       ORDER BY recurring_count DESC, recurring_last_seen_at DESC, id DESC`
  const rows = db.prepare(sql).all(...params)
  return rows.map((r) => ({
    ...r,
    priority: resolveDirtyPriority(r.user_name, watched),
    product: resolveDirtyProduct(r.main_type, map),
  }))
}

/**
 * 「确认已清理」（12-17 拍板 D2）：复现警示的唯一清除出口——人工复核后清除标签，status 保持 cleaned 不动。
 * 只清标签不重置处理痕迹：recurring 归零、记确认人/时间（审计留痕）；recurring_count 与
 * recurring_last_seen_at 保留（同天再次出现时按 D7 不重复计数，但标签会重新打上）。
 * @param {number} id
 * @param {string} username
 * @returns {{ id: number, recurring: 0 } | null} null = 该记录当前无复现警示（或不存在）
 */
export function confirmDirtyRecordCleaned(id, username) {
  const db = getDb()
  const info = db
    .prepare(
      `UPDATE competitor_dirty_records
       SET recurring = 0, recurring_confirmed_by = ?, recurring_confirmed_at = ?
       WHERE id = ? AND recurring = 1`,
    )
    .run(String(username || ''), new Date().toISOString(), id)
  return info.changes > 0 ? { id, recurring: 0 } : null
}

/**
 * admin 重置后门（00:29 拍板：唯一回边，清空操作人/时间；12-09 扩展：评估段一并清回未评估；
 * 12-17 扩展：复现警示一并清零——重置=推倒重来，旧警示无意义）。
 * @param {number} id
 */
export function resetDirtyRecordToPending(id) {
  const db = getDb()
  const info = db
    .prepare(
      `UPDATE competitor_dirty_records
       SET status = 'pending', status_updated_by = '', status_updated_at = '', status_note = NULL,
           assess_decision = NULL, assess_note = NULL, assess_by = '', assess_at = '',
           recurring = 0, recurring_count = 0, recurring_last_seen_at = '',
           recurring_confirmed_by = '', recurring_confirmed_at = ''
       WHERE id = ? AND status != 'pending'`,
    )
    .run(id)
  return info.changes > 0 ? { id, status: 'pending' } : null
}

/**
 * admin 一键清空（12-09 拍板：数据乱了重来——清空全部记录，重新导入历史+拉取近期）。
 * 同时清 ingestion state（防服务重启 catchUp 误判「今天已拉」跳过补拉）。
 * @returns {{ deleted: number }}
 */
export function clearDirtyRecords() {
  const db = getDb()
  const info = db.prepare('DELETE FROM competitor_dirty_records').run()
  // ingestion state 清零（key 对齐 dirtyDataEmailIngestion.js 的 META_KEY_DIRTY_INGESTION_STATE——
  // 防服务重启 catchUp 误判「今天已拉」跳过补拉；跨模块 import 会成环，此处字面量+守卫测试锁定）
  storageRepository.putMeta('competitor_dirty_email_ingestion_state_v1', {
    version: 1, lastFetchDate: '', lastFetchAt: '', lastResult: '', lastError: '', lastInserted: 0, lastSkipped: 0,
  })
  return { deleted: info.changes }
}

/**
 * 本地日期串（防 UTC 滑日——11-21 实锤纪律：种子/统计"今日"必须本地日期拼串）。
 * @param {Date} date
 */
function localDateStr(date) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * 把一个值归一化成本地日历日串 YYYY-MM-DD；无法识别返回 ''（调用方自行兜底）。
 * 接受三种形态（12-17 实测）：
 *   - 'YYYY-MM-DD'（xlsx check_date 原文；新规则下 recurring_last_seen_at 也存此形态）
 *   - ISO 时刻 / Date（旧规则下 recurring_last_seen_at 存的是拉取时刻 ISO——只读兼容）
 * 纯日期串按「本地日历日」原样采用，不过 Date（'2026-12-06' 被 Date 解析会落 UTC 零点，
 * 东八区仍是同一天，但负时区会滑到前一天——数据日期是日历语义，不该被时区移动）。
 * @param {string|Date|null|undefined} v
 */
export function normalizeDirtyDataDate(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : localDateStr(v)
  const s = String(v ?? '').trim()
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    // 拒绝 2026-02-30 这类不存在的日期（Date 会静默进位成 3 月 2 日）
    return localDateStr(d) === `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` ? localDateStr(d) : ''
  }
  // 其余交给 Date：ISO 时刻按本地时区取日；解析不了 → ''
  if (!s) return ''
  const d = new Date(s)
  return isNaN(d.getTime()) ? '' : localDateStr(d)
}

/** "最新数据时间"（MAX pushed_at，精确到秒展示）。 */
export function readDirtyLatestPushedAt() {
  const row = getDb().prepare(`SELECT MAX(pushed_at) AS latest FROM competitor_dirty_records`).get()
  return row && row.latest ? String(row.latest) : ''
}
