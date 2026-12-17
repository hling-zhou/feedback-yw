/**
 * 竞对保障·数据不一致清理——邮件拉取链路。
 * 设计真源：docs/DESIGN-竞对保障数据不一致清理.md §3.3 / §7.1。
 *
 * 职责：每天 18:00 定时 / 手动拉取 → 主题「竞品账号不一致数据」+ 当天（force=含前一天，
 * 23:38 拍板）过滤 → xlsx 附件解析（95 列全存 raw_json）→ 新去重键入库
 * （dirtyDataRepository 共享函数，与手动上传导入同一条链）。
 *
 * 落库成功后触发提醒邮件（00:46 拍板：落库即发，无固定时间——由 dirtyDataReportScheduler 提供，
 * 本模块在入库末尾调用，经 setReportTrigger 注入避免循环依赖）。
 *
 * IMAP 传输层通过 setImapClientFactory 注入（测试 mock；生产 imapflow）——
 * 先例对齐 patrolEmailIngestion.js。
 */
import { simpleParser } from 'mailparser'
import { logAudit } from './audit.js'
import { storageRepository } from './storageRepository.js'
import {
  extractResourceCreateTime,
  insertDirtyRecords,
  normalizeDirtyDataDate,
  readDirtyEmailConfig,
  saveDirtyEmailConfig,
} from './dirtyDataRepository.js'

export const META_KEY_DIRTY_INGESTION_STATE = 'competitor_dirty_email_ingestion_state_v1'

/** @typedef {import('./dirtyDataRepository.js').DirtyRecordInput} DirtyRecordInput */

/** 本地日期 YYYY-MM-DD。 @param {Date} d */
function localDateStr(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// ================================================================ 状态 meta

/** @returns {{ lastFetchDate?: string, lastFetchAt?: string, lastResult?: string, lastError?: string, lastInserted?: number, lastSkipped?: number, lastRecurring?: number } | null} */
export function readDirtyIngestionState() {
  return storageRepository.getMeta(META_KEY_DIRTY_INGESTION_STATE)
}

function writeDirtyIngestionState(state) {
  storageRepository.putMeta(META_KEY_DIRTY_INGESTION_STATE, { version: 1, ...state })
}

export { readDirtyEmailConfig, saveDirtyEmailConfig }

// ================================================================ IMAP 层

/**
 * IMAP 客户端工厂（生产=imapflow；测试经 setImapClientFactory 注入 mock）。
 * 契约：client.connect() / client.searchAndFetch({ since }) → [{ raw, receivedAt }] / client.logout()。
 * @type {(() => any) | null}
 */
let imapClientFactory = null

/** @param {(() => any) | null} factory */
export function setImapClientFactory(factory) {
  imapClientFactory = factory
}

/**
 * 提醒邮件触发器（落库即发，00:46 拍板）。由 index.js 注入 dirtyDataReportScheduler 的发送函数；
 * 循环依赖防火墙：拉取模块不 import 报告模块。
 * @type {((ctx: { trigger: string, inserted: number, skipped: number, recurring?: number }) => Promise<void>) | null}
 */
let reportTrigger = null

/** @param {((ctx: { trigger: string, inserted: number, skipped: number }) => Promise<void>) | null} fn */
export function setDirtyReportTrigger(fn) {
  reportTrigger = fn
}

/**
 * 默认 imapflow 实现：拉取 since 起的邮件原文。
 * @param {import('./dirtyDataRepository.js').DirtyEmailConfig} config
 * @param {Date} since
 * @returns {Promise<Array<{ raw: string, receivedAt: Date }>>}
 */
async function fetchViaImapflow(config, since) {
  const { ImapFlow } = await import('imapflow')
  const authCode = config.imapAuthCode || process.env.DIRTY_DATA_EMAIL_AUTH_CODE || ''
  const client = new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: config.imapTls,
    auth: { user: config.imapUser, pass: authCode },
    logger: false,
  })
  await client.connect()
  try {
    const lock = await client.getMailboxLock('INBOX')
    try {
      const uids = await client.search({ since })
      /** @type {Array<{ raw: string, receivedAt: Date }>} */
      const messages = []
      for (const uid of uids || []) {
        const msg = await client.fetchOne(String(uid), { source: true, envelope: true })
        if (!msg?.source) continue
        messages.push({
          raw: msg.source.toString('utf-8'),
          receivedAt: msg.envelope?.date ? new Date(msg.envelope.date) : new Date(),
        })
      }
      return messages
    } finally {
      lock.release()
    }
  } finally {
    await client.logout().catch(() => client.disconnect())
  }
}

/**
 * 拉取 since 起的邮件（工厂优先→imapflow）。
 * @param {import('./dirtyDataRepository.js').DirtyEmailConfig} config
 * @param {Date} since
 * @returns {Promise<Array<{ raw: string, receivedAt: Date }>>}
 */
async function fetchEmailsSince(config, since) {
  if (imapClientFactory) {
    const client = imapClientFactory()
    await client.connect()
    try {
      return await client.searchAndFetch({ since })
    } finally {
      await client.logout?.()
    }
  }
  return fetchViaImapflow(config, since)
}

// ================================================================ 解析层

/**
 * 主题过滤：含配置关键词（默认"竞品账号不一致数据"）。
 * @param {string} subject
 * @param {import('./dirtyDataRepository.js').DirtyEmailConfig} config
 */
export function matchDirtySubject(subject, config) {
  const keyword = String(config.subjectKeyword || '竞品账号不一致数据')
  return String(subject || '').includes(keyword)
}

/**
 * 日期窗口：默认当天；force=true 含前一天（23:38 拍板）。
 * @param {Date} date
 * @param {{ emailDate: string, todayStr: string }} ctx
 */
export function withinDirtyDateWindow(date, ctx) {
  const d = localDateStr(date)
  return d === ctx.todayStr || d === ctx.emailDate // emailDate=昨天（force 时）或今天
}

/**
 * xlsx 附件 → DirtyRecordInput[]（95 列全存 raw；取用字段白名单直列，设计 §3.3）。
 * 列缺失按空值处理（不炸——上游表头演进兼容）。
 * @param {Buffer} buffer
 */
export async function parseDirtyXlsx(buffer) {
  const XLSX = await import('xlsx')
  const wb = XLSX.read(buffer, { type: 'buffer' })
  const first = wb.SheetNames[0]
  if (!first) return []
  const sheet = wb.Sheets[first]
  /** @type {Record<string, unknown>[]} */
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: false })
  return rows.map((raw) => {
    const num = (v) => (v === null || v === undefined || v === '' ? '' : String(v))
    /** @type {DirtyRecordInput} */
    const input = {
      poolId: num(raw.pool_id),
      group: num(raw.group),
      type: num(raw.type),
      mainType: num(raw.main_type) || num(raw.type),
      resid: num(raw.resid),
      resname: num(raw.resname),
      reason: num(raw.reason),
      userName: num(raw.user_name),
      userId: num(raw.user_id),
      resourceCreateTime: extractResourceCreateTime(raw),
      customerName: num(raw.customer_name),
      customerId: num(raw.customer_id),
      poolName: num(raw.pool_name),
      region: num(raw.region),
      // 数据日期（12-17 拍板）：复现按天计数的依据。取 check_date（整份文件只有 1 个值、形态 YYYY-MM-DD，
      // 12-17 四份样例实测）；min_check_date 混了首次发现日期不用。识别不出留空——回退到拉取当天
      // 由 insertDirtyRecords 统一处理，规则只写一处。
      dataDate: normalizeDirtyDataDate(raw.check_date),
      raw,
    }
    return input
  })
}

/**
 * 单封邮件 → 附件记录集（取第一个 xlsx 附件；主题+日期过滤在调用方）。
 * @param {{ raw: string, receivedAt: Date }} message
 */
async function extractDirtyRecordsFromEmail(message) {
  const parsed = await simpleParser(message.raw)
  const attachments = Array.isArray(parsed.attachments) ? parsed.attachments : []
  for (const att of attachments) {
    const filename = String(att.filename || '')
    if (!/\.(xlsx|xls)$/i.test(filename)) continue
    const buffer = Buffer.from(att.content)
    const records = await parseDirtyXlsx(buffer)
    if (records.length > 0) {
      return { records, subject: String(parsed.subject || '') }
    }
  }
  return null
}

// ================================================================ 入口

/**
 * 拉取并入库（定时/手动共用）。返回拉取结果；失败抛异常由调度层记录。
 * @param {{ trigger?: 'schedule' | 'catch-up' | 'manual', force?: boolean, now?: () => Date }} options
 */
export async function runDirtyDataEmailIngestion(options = {}) {
  const trigger = options.trigger || 'manual'
  const nowFn = options.now || (() => new Date())
  const config = readDirtyEmailConfig()
  const force = options.force === true
  const today = nowFn()
  const todayStr = localDateStr(today)
  // 窗口：默认当天 00:00 起；force 含前一天（23:38 拍板，补漏昨天邮件）
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  const since = force ? new Date(yesterday.getFullYear(), yesterday.getMonth(), yesterday.getDate(), 0, 0, 0, 0)
    : new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0)
  const emailDateStr = force ? localDateStr(yesterday) : todayStr

  const messages = await fetchEmailsSince(config, since)
  let totalInserted = 0
  let totalSkipped = 0
  // 复现警示聚合（12-17）：已清理记录再次出现的条数，透传给提醒邮件做重点提醒
  let totalRecurring = 0
  // 关注账号过滤聚合（12-12 拍板 A+回显）：拉取结果带过滤计数与清单外账号名单
  let totalFiltered = 0
  /** @type {Map<string, number>} */
  const filteredAccounts = new Map()
  let matchedMails = 0
  /** @type {string[]} */
  const errors = []

  for (const message of messages) {
    const parsedSubject = await readSubjectOnly(message)
    if (!matchDirtySubject(parsedSubject, config)) continue
    if (!withinDirtyDateWindow(message.receivedAt, { todayStr, emailDate: emailDateStr })) continue
    matchedMails += 1
    try {
      const extracted = await extractDirtyRecordsFromEmail(message)
      if (!extracted || extracted.records.length === 0) {
        errors.push(`主题命中但无 xlsx 附件记录：${parsedSubject}`)
        continue
      }
      const res = insertDirtyRecords(extracted.records, {
        pushedAt: new Date().toISOString(),
        emailDate: localDateStr(message.receivedAt),
        // 复现按天计数依据 = 数据日期（12-17 拍板）：取邮件接收日，补拉前一天时不会算到拉取当天
        dataDate: localDateStr(message.receivedAt),
        trigger,
      })
      totalInserted += res.inserted
      totalSkipped += res.skipped
      totalRecurring += res.recurring || 0
      totalFiltered += res.filtered || 0
      for (const fa of res.filteredAccounts || []) {
        filteredAccounts.set(fa.account, (filteredAccounts.get(fa.account) || 0) + fa.count)
      }
    } catch (err) {
      errors.push(`邮件处理失败 ${parsedSubject}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  writeDirtyIngestionState({
    lastFetchDate: todayStr,
    lastFetchAt: new Date().toISOString(),
    lastResult: errors.length > 0 ? 'partial' : 'ok',
    lastError: errors.join('; ').slice(0, 500),
    lastInserted: totalInserted,
    lastSkipped: totalSkipped,
    lastRecurring: totalRecurring,
    trigger,
  })
  logAudit({
    username: trigger === 'manual' ? 'manual' : 'system-scheduler',
    action: 'competitor_dirty.email_ingestion',
    detail: { trigger, matchedMails, totalInserted, totalSkipped, totalRecurring, errors: errors.slice(0, 3) },
  })

  // 落库成功即发提醒（00:46 拍板）——有入库数据才触发；拉不到邮件不触发
  if (reportTrigger && totalInserted + totalSkipped > 0) {
    try {
      await reportTrigger({ trigger, inserted: totalInserted, skipped: totalSkipped, recurring: totalRecurring })
    } catch (err) {
      console.error('[dirty-data] 提醒邮件发送失败：', err)
    }
  }

  const filteredAccountList = [...filteredAccounts.entries()].sort((a, b) => b[1] - a[1]).map(([account, count]) => ({ account, count }))
  return { matchedMails, totalInserted, totalSkipped, totalRecurring, totalFiltered, filteredAccounts: filteredAccountList, errors }
}

/** 只解析主题（避免全量 MIME 解析两次）。 @param {{ raw: string }} message */
async function readSubjectOnly(message) {
  try {
    const parsed = await simpleParser(message.raw, { keepTopBody: true })
    return String(parsed.subject || '')
  } catch {
    return ''
  }
}

// ================================================================ 调度器

let ingestionTimer = null

/**
 * 启动 18:00 定时拉取（对齐 patrolEmailIngestion 调度形态：setTimeout + 自愈 + 10 分钟轮询配置）。
 * @param {() => Date} [nowFn] 测试可注入时钟
 * @returns {() => void} stop
 */
export function startDirtyDataEmailScheduler(nowFn = () => new Date()) {
  const FETCH_TIME = '18:00'

  const nextFetchAt = () => {
    const now = nowFn()
    const [h, m] = FETCH_TIME.split(':').map(Number)
    const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, 0, 0)
    if (candidate.getTime() > now.getTime()) return candidate
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, h, m, 0, 0)
  }

  const arm = () => {
    const config = readDirtyEmailConfig()
    if (!config.enabled) {
      ingestionTimer = setTimeout(arm, 10 * 60 * 1000)
      return
    }
    const delay = nextFetchAt().getTime() - nowFn().getTime() + 1000
    ingestionTimer = setTimeout(async () => {
      try {
        await runDirtyDataEmailIngestion({ trigger: 'schedule' })
      } catch (err) {
        console.error('[dirty-data] 定时拉取异常：', err)
      }
      arm()
    }, delay)
  }

  const catchUp = async () => {
    const config = readDirtyEmailConfig()
    const state = readDirtyIngestionState()
    const today = localDateStr(nowFn())
    const due = nextFetchAt().getTime() <= nowFn().getTime() + 60 * 1000
    if (config.enabled && state?.lastFetchDate !== today && due) {
      try {
        await runDirtyDataEmailIngestion({ trigger: 'catch-up' })
      } catch (err) {
        console.error('[dirty-data] 启动补拉异常：', err)
      }
    }
    arm()
  }
  catchUp()
  return () => {
    if (ingestionTimer) clearTimeout(ingestionTimer)
    ingestionTimer = null
  }
}
