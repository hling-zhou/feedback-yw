/**
 * 竞对保障·数据不一致清理——处理提醒邮件（T3）。
 * 设计真源：docs/DESIGN-竞对保障数据不一致清理.md §7（00:31~00:46 逐项拍板）。
 *
 * 触发链：落库成功即发（00:46 拍板，无固定时间、无独立 timer）——由
 * dirtyDataEmailIngestion 在入库末尾经 setDirtyReportTrigger 注入的本模块
 * maybeSendDirtyReportAfterIngestion 触发；手动"发送测试"直发。
 *
 * 学巡检日报骨架（build/render/send 三段分离 + 收件组/通道复用 mailRepository +
 * 审计），内脏不同：存量催办口径（"至今还有多少没处理"），数字与页面 stats 同源。
 */
import { logAudit } from './audit.js'
import { getMailChannelById, getPublicAppUrl, listMailGroups } from './mailRepository.js'
import { sendSmtpMail, setMailTransportFactory } from './mail/smtp.js'
import { storageRepository } from './storageRepository.js'
import {
  buildDirtyStats,
  listRecurringDirtyRecords,
  readDirtyReportConfig,
  saveDirtyReportConfig,
} from './dirtyDataRepository.js'

export { readDirtyReportConfig, saveDirtyReportConfig }
export { setMailTransportFactory }

export const META_KEY_DIRTY_REPORT_STATE = 'competitor_dirty_report_state_v1'

/** @returns {{ lastSentAt?: string, lastResult?: string, lastError?: string, lastTrigger?: string } | null} */
export function readDirtyReportState() {
  return storageRepository.getMeta(META_KEY_DIRTY_REPORT_STATE)
}

function writeDirtyReportState(state) {
  storageRepository.putMeta(META_KEY_DIRTY_REPORT_STATE, { version: 1, ...state })
}

// ================================================================ 构建（纯函数，可单测）

/**
 * 摘要构建（§7.2 数字同源：直接消费 buildDirtyStats 聚合，与页面统计卡片同口径）。
 * @param {{ stats?: ReturnType<typeof buildDirtyStats> }} [options]
 */
export function buildDirtyDigest(options = {}) {
  const stats = options.stats || buildDirtyStats()
  // 五态（12-09）：pending 拆待评估/待清理；提醒口径 = 未到终态的都算待处理（两阶段之和）
  const unassessed = stats.statusTotal.unassessed || 0
  const included = stats.statusTotal.included || 0
  const pending = unassessed + included
  // 复现警示（12-17 拍板）：已清理记录再次出现的条数。有复现不算平静日——
  // 「已全部处理完毕」与「有 N 条复现」自相矛盾，必须走非平静日渲染把警示块发出去。
  const recurringTotal = stats.recurringTotal || 0
  const quiet = pending === 0 && recurringTotal === 0
  const recurringRows = listRecurringDirtyRecords().map((r) => ({
    id: r.id,
    product: r.product,
    userName: String(r.user_name || ''),
    resid: String(r.resid || ''),
    type: String(r.type || ''),
    poolName: String(r.pool_name || ''),
    count: Number(r.recurring_count) || 0,
    cleanedBy: String(r.status_updated_by || ''),
    cleanedAt: String(r.status_updated_at || ''),
    lastSeenAt: String(r.recurring_last_seen_at || ''),
  }))

  /** @type {{ priority: 'high' | 'medium' | 'low', pending: number, accounts: Array<{ name: string, count: number }> }[]} */
  const priorityRows = (['high', 'medium', 'low']).map((p) => {
    const b = stats.byPriorityStatus[p] || {}
    const pendingN = (b.unassessed || 0) + (b.included || 0)
    const accounts = Object.entries(stats.namedByPriority[p] || {})
      .map(([name, count]) => ({ name, count }))
      .sort((a, b2) => b2.count - a.count)
    return { priority: p, pending: pendingN, accounts }
  })

  /** @type {Array<{ product: string, total: number, todayNew: number, pending: number, unassessed: number, included: number, pendingHigh: number, pendingMedium: number, cleaned: number, uncleanable: number, ignored: number }>} */
  const productRows = Object.keys(stats.byProduct)
    .map((product) => {
      const s = stats.byProduct[product]
      const hp = stats.pendingPriorityByProduct[product] || { high: 0, medium: 0 }
      return {
        product,
        total: (s.unassessed || 0) + (s.included || 0) + s.ignored + s.cleaned + s.uncleanable,
        todayNew: stats.todayNewByProduct[product] || 0,
        pending: (s.unassessed || 0) + (s.included || 0),
        unassessed: s.unassessed || 0,
        included: s.included || 0,
        pendingHigh: hp.high,
        pendingMedium: hp.medium,
        cleaned: s.cleaned,
        uncleanable: s.uncleanable,
        ignored: s.ignored,
      }
    })
    .sort((a, b) => b.total - a.total)

  const hb = stats.byPriorityStatus.high || {}
  const mb = stats.byPriorityStatus.medium || {}
  const highMediumPending = (hb.unassessed || 0) + (hb.included || 0) + (mb.unassessed || 0) + (mb.included || 0)
  return {
    date: localDateStr(new Date()),
    total: stats.total,
    pending,
    unassessed,
    included,
    todayNew: stats.todayNew,
    todayNewPriority: stats.todayNewPriority,
    quiet,
    highMediumPending,
    priorityRows,
    productRows,
    recurringTotal,
    recurringRows,
  }
}

/** 本地日期。 @param {Date} d */
function localDateStr(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// ================================================================ 渲染（纯函数，可单测）

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const PRIORITY_LABELS = { high: '高', medium: '中', low: '低' }

/** ISO 时间 → 本地「MM-DD HH:mm」（邮件表格用；无效时间返回空串）。 @param {string} iso */
function fmtShort(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 复现警示块（12-17 拍板）：红色警示条 + 明细表 + 直达清单。置于正文最前（总览行之前），
 * 让收件人第一眼看到。明细列含「清理人 / 清理时间」——收件人可直接定位是谁、何时标的已清理。
 * @param {ReturnType<typeof buildDirtyDigest>} digest
 * @param {(path: string, text: string) => string} link
 */
function renderRecurringBlock(digest, link) {
  if (digest.recurringTotal <= 0 || digest.recurringRows.length === 0) return []
  const lines = []
  const RED = '#d4380d'
  lines.push(`<p style="margin:0 0 12px;padding:10px 12px;background:#fff1f0;border-left:4px solid ${RED};border-radius:0 6px 6px 0;">`)
  lines.push(`<strong style="color:${RED};font-size:15px;">⚠ 已清理记录复现 ${digest.recurringTotal} 条，疑似清理不彻底，请优先复核</strong><br>`)
  lines.push(`<span style="font-size:12px;color:#4e5969;">以下记录已反馈「已清理」，但在最新巡检结果中再次出现。请核实清理是否彻底；确认无误后可在页面点「确认已清理」清除警示。</span>`)
  lines.push(`</p>`)
  lines.push(`<table style="border-collapse:collapse;font-size:12px;margin:0 0 8px;">`)
  lines.push(`<tr><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">产品</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">账号名称</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">资源 ID</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">资源类型</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">复现天数</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">清理人</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">清理时间</th></tr>`)
  const TD = 'padding:4px 10px;border-bottom:1px solid #f0f1f2;'
  for (const r of digest.recurringRows) {
    lines.push(`<tr><td style="${TD}">${esc(r.product)}</td><td style="${TD}">${esc(r.userName) || '—'}</td><td style="${TD}font-family:monospace;">${esc(r.resid) || '—'}</td><td style="${TD}">${esc(r.type) || '—'}</td><td style="${TD}color:${RED};font-weight:600;">${r.count}</td><td style="${TD}">${esc(r.cleanedBy) || '—'}</td><td style="${TD}">${esc(fmtShort(r.cleanedAt)) || '—'}</td></tr>`)
  }
  lines.push(`</table>`)
  lines.push(`<p style="margin:0 0 12px;font-size:12px;color:#4e5969;">直达清单：${link('/competitor-dirty?status=cleaned&recurring=1', '已清理且复现')}</p>`)
  return lines
}

/**
 * HTML 渲染（§7.2：① 总览行 ② 点名表 ③ 产品表 ⑤ 平静日模板；system-ui + 左边框条，同巡检视觉）。
 * @param {ReturnType<typeof buildDirtyDigest>} digest
 * @param {{ appUrl?: string }} [options]
 */
export function renderDirtyDigestHtml(digest, options = {}) {
  const base = String(options.appUrl || '').replace(/\/+$/, '')
  const link = (path, text) =>
    base ? `<a href="${esc(base)}${esc(path)}" style="color:#165dff;">${esc(text)}</a>` : esc(text)

  const lines = []
  lines.push('<div style="font-family:system-ui,sans-serif;color:#1f2329;font-size:14px;line-height:1.7;">')

  // ⓪ 复现警示块（12-17 拍板）——置于最前；recurring=0 时零输出（不影响既有正文）
  lines.push(...renderRecurringBlock(digest, link))

  // ① 总览行（蓝条）——今日新增带高/中分项（00:41 拍板，非零才显示）
  const todayNewDetail = digest.todayNewPriority.high + digest.todayNewPriority.medium > 0
    ? `（高 ${digest.todayNewPriority.high} / 中 ${digest.todayNewPriority.medium}）`
    : ''
  if (digest.quiet) {
    lines.push(`<p style="margin:0 0 12px;padding:8px 10px;background:#f0f9eb;border-left:3px solid #52c41a;border-radius:0 6px 6px 0;">`)
    lines.push(`<strong>存量 ${digest.total} 条记录已全部处理完毕</strong>；今日新增 ${digest.todayNew} 条${todayNewDetail}。`)
    lines.push(`</p>`)
  } else {
    lines.push(`<p style="margin:0 0 12px;padding:8px 10px;background:#f7f8fa;border-left:3px solid #534ab7;border-radius:0 6px 6px 0;">`)
    lines.push(`<strong>竞对保障 · 数据不一致待处理提醒</strong> · ${esc(digest.date)}<br>`)
    lines.push(`存量记录共 <strong>${digest.total}</strong> 条，其中待处理 <strong style="color:#d4380d;">${digest.pending}</strong> 条（待评估 ${digest.unassessed} / 待清理 ${digest.included}）；今日新增 <strong>${digest.todayNew}</strong> 条${todayNewDetail}。`)
    lines.push(`</p>`)
  }

  // ② 优先级点名表（高/中逐账号带条数；低只报数；高/中均为 0 不显示——00:33 拍板）
  if (!digest.quiet && digest.highMediumPending > 0) {
    lines.push(`<p style="margin:0 0 6px;padding:6px 10px;background:#fff7e8;border-left:3px solid #d48806;border-radius:0 6px 6px 0;font-size:13px;">`)
    lines.push(`<strong style="color:#d48806;">⚡ 高/中优先级待处理 ${digest.highMediumPending} 条，详见表</strong>`)
    lines.push(`</p>`)
    lines.push(`<table style="border-collapse:collapse;font-size:12px;margin:0 0 12px;">`)
    lines.push(`<tr><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">优先级</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">待处理</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">涉及账号</th></tr>`)
    for (const row of digest.priorityRows) {
      if (row.priority === 'low' && row.pending === 0 && digest.total === 0) continue
      const accounts = row.priority === 'low'
        ? '（不点名，只报数）'
        : row.accounts.map((a) => esc(a.name) + '（' + a.count + '）').join('、') || '—'
      const color = row.priority === 'high' ? '#d4380d' : row.priority === 'medium' ? '#d48806' : '#4e5969'
      lines.push(`<tr><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;color:${color};font-weight:600;">${PRIORITY_LABELS[row.priority]}</td><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${row.pending}</td><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${accounts}</td></tr>`)
    }
    lines.push(`</table>`)
    lines.push(`<p style="margin:0 0 12px;font-size:12px;color:#4e5969;">直达清单：${link('/competitor-dirty?priority=high&status=unassessed', '高优先级待评估')} · ${link('/competitor-dirty?priority=medium&status=unassessed', '中优先级待评估')} · ${link('/competitor-dirty?priority=high&status=included', '高优先级待清理')} · ${link('/competitor-dirty?priority=medium&status=included', '中优先级待清理')}</p>`)
  }

  // ③ 产品分布表（总数带今日新增；待处理带高/中分项——00:34 拍板）
  lines.push(`<table style="border-collapse:collapse;font-size:12px;margin:0 0 12px;">`)
  lines.push(`<tr><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">产品</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">总数(今日新增)</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">待评估</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">待清理</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">已清理</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">无法清理</th><th style="text-align:left;padding:4px 10px;border-bottom:1px solid #e5e6eb;">不予清理</th></tr>`)
  for (const row of digest.productRows) {
    const totalCell = row.todayNew > 0 ? `${row.total}（今日新增 ${row.todayNew}）` : String(row.total)
    const unassessedCell = String(row.unassessed)
    const hm = row.pendingHigh + row.pendingMedium
    const includedCell = hm > 0 ? `${row.included}（<span style="color:#d4380d;">高 ${row.pendingHigh} / 中 ${row.pendingMedium}</span>）` : String(row.included)
    lines.push(`<tr><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${esc(row.product)}</td><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${totalCell}</td><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${unassessedCell}</td><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${includedCell}</td><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${row.cleaned}</td><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${row.uncleanable}</td><td style="padding:4px 10px;border-bottom:1px solid #f0f1f2;">${row.ignored}</td></tr>`)
  }
  lines.push(`</table>`)

  // ④ 处理入口
  lines.push(`<p style="margin:0 0 4px;font-size:12px;color:#4e5969;">处理入口：${link('/competitor-dirty', '竞对·数据不一致清理')}（本邮件数字与页面统计卡片同源同口径）</p>`)
  lines.push('</div>')
  return lines.join('')
}

// ================================================================ 发送

/** @param {string[]} groupIds @returns {{ to: string[], cc: string[] }} */
function resolveDirtyReportRecipients(groupIds) {
  const groups = listMailGroups()
  /** @type {Set<string>} */
  const toSet = new Set()
  /** @type {Set<string>} */
  const ccSet = new Set()
  for (const g of groups) {
    if (!groupIds.includes(g.id)) continue
    for (const email of g.emails || []) toSet.add(email)
    for (const email of g.cc || []) ccSet.add(email)
  }
  return { to: [...toSet], cc: [...ccSet] }
}

/**
 * 邮件主题（纯函数，可单测）。三种形态：
 *  - 有复现：`…待处理提醒 · {date} · ⚠复现 N 条 · 待处理 M 条`（M=0 也用提醒形态，不走简报）
 *  - 平静日：`…处理简报 · {date} · 已全部处理完毕`
 *  - 常规：`…待处理提醒 · {date} · 待处理 M 条`
 * @param {ReturnType<typeof buildDirtyDigest>} digest
 */
export function buildDirtyReportSubject(digest) {
  if (digest.recurringTotal > 0) {
    return `【竞对保障】数据不一致待处理提醒 · ${digest.date} · ⚠复现 ${digest.recurringTotal} 条 · 待处理 ${digest.pending} 条`
  }
  return digest.quiet
    ? `【竞对保障】数据不一致处理简报 · ${digest.date} · 已全部处理完毕`
    : `【竞对保障】数据不一致待处理提醒 · ${digest.date} · 待处理 ${digest.pending} 条`
}

/**
 * 发送提醒（含平静日 includeQuiet 判定）。
 * @param {{ trigger: string }} options
 * @returns {Promise<{ ok: boolean, skipped?: string, error?: string, digest?: ReturnType<typeof buildDirtyDigest> }>}
 */
export async function sendDirtyReport(options = {}) {
  const trigger = options.trigger || 'manual'
  const config = readDirtyReportConfig()
  if (!config.enabled) return { ok: true, skipped: 'disabled' }
  const digest = buildDirtyDigest()
  if (digest.quiet && !config.includeQuiet) {
    writeDirtyReportState({ lastSentAt: new Date().toISOString(), lastResult: 'quiet_skipped', lastTrigger: trigger })
    return { ok: true, skipped: 'quiet', digest }
  }
  const recipients = resolveDirtyReportRecipients(config.groupIds)
  if (recipients.to.length === 0) {
    const error = '收件人群组为空或群组内无邮箱'
    writeDirtyReportState({ lastSentAt: new Date().toISOString(), lastResult: 'error', lastError: error, lastTrigger: trigger })
    logAudit({ username: 'system', action: 'competitor_dirty.report_send', detail: { trigger, result: 'error', error } })
    return { ok: false, error, digest }
  }
  const channel = getMailChannelById(config.channelId)
  if (!channel) {
    const error = '未在提醒设置中选择发信通道（通道可在 Settings → 邮件 tab 维护）'
    writeDirtyReportState({ lastSentAt: new Date().toISOString(), lastResult: 'error', lastError: error, lastTrigger: trigger })
    logAudit({ username: 'system', action: 'competitor_dirty.report_send', detail: { trigger, result: 'error', error } })
    return { ok: false, error, digest }
  }
  try {
    const subject = buildDirtyReportSubject(digest)
    const html = renderDirtyDigestHtml(digest, { appUrl: getPublicAppUrl() })
    const recurringText = digest.recurringTotal > 0 ? `，⚠已清理记录复现 ${digest.recurringTotal} 条` : ''
    const text = `竞对保障提醒：存量 ${digest.total} 条，待处理 ${digest.pending} 条${recurringText}，今日新增 ${digest.todayNew} 条。`
    await sendSmtpMail(channel, { to: recipients.to, cc: recipients.cc, subject, html, text })
    writeDirtyReportState({ lastSentAt: new Date().toISOString(), lastResult: 'ok', lastTrigger: trigger })
    logAudit({ username: 'system', action: 'competitor_dirty.report_send', detail: { trigger, result: 'ok', to: recipients.to.length, recurring: digest.recurringTotal } })
    return { ok: true, digest }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    writeDirtyReportState({ lastSentAt: new Date().toISOString(), lastResult: 'error', lastError: error.slice(0, 300), lastTrigger: trigger })
    logAudit({ username: 'system', action: 'competitor_dirty.report_send', detail: { trigger, result: 'error', error: error.slice(0, 300) } })
    return { ok: false, error, digest }
  }
}

/**
 * 拉取链路末尾触发（落库即发，00:46 拍板）——注入给 setDirtyReportTrigger。
 * enabled=false 时静默跳过（返回 skipped），不阻塞拉取链路。
 * @param {{ trigger: string, inserted: number, skipped: number }} ctx
 */
export async function maybeSendDirtyReportAfterIngestion(ctx) {
  const config = readDirtyReportConfig()
  if (!config.enabled) return { ok: true, skipped: 'disabled' }
  return sendDirtyReport({ trigger: ctx.trigger })
}
