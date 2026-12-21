import * as XLSX from 'xlsx'
import {
  callbackNonTenItemKey,
  questionnaireCallbackItemKey,
  toMergedFollowupKey,
} from './callbackRecommendations.js'
import { isValidCustomerText } from './reasonTaxonomy.js'
import { SOURCE_RECORD_GROUP_ORDER } from './sourceRecordDetails.js'

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}

function downloadWorkbook(wb, filename) {
  const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  triggerDownload(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    filename,
  )
}

function joinLabeledParts(parts) {
  return (parts || []).filter((part) => part && String(part).trim()).join('；')
}

/**
 * 来源原始记录 id 归一化：去空、转字符串、去重，保持首次出现的顺序（2026-12-18 设计 D9）。
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeSourceRecordIds(value) {
  const ids = []
  const seen = new Set()
  for (const raw of Array.isArray(value) ? value : []) {
    const text = String(raw ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    ids.push(text)
  }
  return ids
}

/**
 * 【原话】段文本：quoteSummary 形如「原话A（2）；原话B（1）」，逐条过滤占位词
 * （无/不涉及 等，判据单源 isValidCustomerText）。过滤后为空则返回空串，整段不输出。
 */
function buildQuoteSegment(quoteSummary) {
  const kept = String(quoteSummary || '')
    .split('；')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const text = entry.replace(/（\d+）$/, '').trim()
      return isValidCustomerText(text) ? entry : ''
    })
    .filter(Boolean)
  return kept.length ? `【原话】${kept.join('；')}` : ''
}

export function buildQuestionnaireFollowupFeedback(item) {
  // 11-23 需求一步骤 2：【原话】段接入（quoteSummary=commentText 域真原话）+
  // 防冒充闸：quote 与反馈原因片段完全相等时不标（导入链 comment 回退取了选项列的
  // 病态记录——是选项复读不是客户打的话，宁缺勿假）。
  const reasonBits = String(item?.feedbackReasonSummary || '').split('；').flatMap((bit) =>
    bit.split('（')[0].split(';'))
  const quote = String(item?.quoteSummary || '').replace(/（\d+）$/, '')
  const isQuoteImpersonation = quote && reasonBits.some((bit) => bit.trim() === quote.trim())
  // 12-19 设计 D3：原话为占位词（无/不涉及 等）时不输出【原话】段——过滤判据单源 reasonTaxonomy
  return joinLabeledParts([
    item?.scoreBreakdown ? `7分以下分布：${item.scoreBreakdown}` : '',
    item?.feedbackReasonSummary ? `反馈原因：${item.feedbackReasonSummary}` : '',
    quote && !isQuoteImpersonation ? buildQuoteSegment(item.quoteSummary) : '',
  ])
}

export function buildCallbackNonTenFollowupFeedback(item) {
  return joinLabeledParts([
    `原工单编号：${item?.originalTicketId || ''}`,
    `投诉整体服务评价：${item?.score ?? ''}`,
    `不满原因：${item?.dissatisfactionReason || ''}`,
    `客户请求内容：${item?.customerRequest || ''}`,
    `问题原因：${item?.problemCause || ''}`,
  ])
}

/**
 * 合并后记录的身份键（2026-12-20 设计 D7）：官网行与短信行按「客户 × 产品 × 月份」归为一组，
 * 身份沿用官网条目键 q:…（短信条目键 s:… 换前缀）。同一客户不同月份的键不同，天然不合并。
 * @param {{ itemKey?: string }} entry
 */
function mergedGroupKey(entry) {
  return toMergedFollowupKey(entry?.itemKey || '')
}

/**
 * 发送省代表回访 / 存档产品部溯源时，把勾选的官网行与短信行按「客户 × 产品 × 月份」合并
 * （2026-12-20 拍板，设计 D7 / D16 / D17）。合并只发生在这两个出口——清单页按渠道分 tab、各自勾选。
 *
 * 规则：
 * - 一组内任意一行被勾选即产生一条记录；只有短信行被勾选时也产生一条（身份仍是 q: 键）；
 * - 客户反馈 = 官网部分（7分以下分布 / 反馈原因 / 【原话】）与短信部分合并，短信段落前带
 *   「短信渠道」标识；两部分各自的占位词【原话】已在 buildQuestionnaireFollowupFeedback 过滤；
 * - sourceRecordIds = 官网记录 id ∪ 短信记录 id（顺序：官网在前，短信在后，去重）；
 * - recommendedReason 取官网行的，没有官网行时取短信行的。
 *
 * 输入是「已勾选」的条目（调用方已按 decisions 过滤），输出保持输入的首次出现顺序。
 *
 * @param {Array<{
 *   itemKey?: string, channel?: string, evidenceRecordIds?: string[], [key: string]: unknown
 * }>} selectedEntries 已勾选的官网条目与短信条目
 * @returns {Array<ReturnType<typeof toQuestionnaireFollowupRow> & { sourceRecordIds: string[] }>}
 */
export function mergeFollowupEntries(selectedEntries) {
  /** @type {Map<string, { console?: object; sms?: object; order: number }>} */
  const groups = new Map()
  let order = 0
  for (const entry of selectedEntries || []) {
    if (!entry) continue
    const key = mergedGroupKey(entry)
    if (!key) continue
    const slot = groups.get(key) || { order: order++ }
    if (entry.channel === 'sms') slot.sms = slot.sms || entry
    else slot.console = slot.console || entry
    groups.set(key, slot)
  }
  const merged = []
  for (const [key, slot] of groups) {
    const primary = slot.console || slot.sms
    const row = toQuestionnaireFollowupRow(primary)
    const consoleFeedback = slot.console ? buildQuestionnaireFollowupFeedback(slot.console) : ''
    const smsFeedback = slot.sms ? buildQuestionnaireFollowupFeedback(slot.sms) : ''
    const feedbackParts = []
    if (consoleFeedback) feedbackParts.push(consoleFeedback)
    if (smsFeedback) feedbackParts.push(`【短信渠道】${smsFeedback}`)
    const sourceRecordIds = []
    const seen = new Set()
    // 构建函数产出的条目带 evidenceRecordIds（入选记录 id），没有 triggerRecords 字段
    for (const entry of [slot.console, slot.sms]) {
      for (const id of entry?.evidenceRecordIds || []) {
        const text = String(id || '')
        if (!text || seen.has(text)) continue
        seen.add(text)
        sourceRecordIds.push(text)
      }
    }
    merged.push({
      ...row,
      itemKey: key,
      客户反馈: feedbackParts.join('；'),
      recommendedReason: slot.console?.recommendedReason || slot.sms?.recommendedReason || row.recommendedReason,
      sourceRecordIds,
    })
  }
  return merged
}

export function toQuestionnaireFollowupRow(item) {
  const firstRecord = item?.triggerRecords?.[0]
  const loginAccountName = firstRecord?.sourceColumns?.['登录账号名称'] || firstRecord?.sourceColumns?.['登陆账号名称'] || ''
  return {
    itemKey: item?.itemKey || questionnaireCallbackItemKey(item),
    sourceType: 'questionnaire',
    数据月份: (item?.importMonths || []).filter(Boolean).join('、'),
    客户名称: item?.customerName || '',
    客户编码: item?.customerCode || '',
    登录账号名称: loginAccountName,
    产品名称: item?.productName || '',
    客户反馈: buildQuestionnaireFollowupFeedback(item),
    recommendedReason: item?.recommendedReason || item?.reasonSummary || '',
    // 2026-12-18 设计 D9：来源原始记录 id = 该条目的入选记录 id（存档溯源时随 payload 落库）
    sourceRecordIds: normalizeSourceRecordIds(item?.evidenceRecordIds),
  }
}

export function toCallbackNonTenFollowupRow(item) {
  return {
    itemKey: item?.itemKey || callbackNonTenItemKey(item),
    sourceType: 'callback_non_ten',
    数据月份: item?.importMonth || '',
    客户名称: item?.customerName || '',
    客户编码: item?.customerCode || '',
    登录账号名称: item?.loginAccountName || '',
    产品名称: item?.productName || '',
    客户反馈: buildCallbackNonTenFollowupFeedback(item),
    相应投诉工单: item?.originalTicketId || '',
    // 投诉回访条目是「一条记录一条」，来源就是它自己的回访工单记录
    sourceRecordIds: normalizeSourceRecordIds(item?.evidenceRecordIds ?? [item?.id]),
  }
}

export function buildFollowupTableExportRows(rows) {
  return (rows || []).map((item) => ({
    数据月份: item.数据月份 || '',
    客户名称: item.客户名称 || '',
    客户编码: item.客户编码 || '',
    登录账号名称: item.登录账号名称 || '',
    产品名称: item.产品名称 || '',
    相应投诉工单: item.相应投诉工单 || '',
    客户反馈: item.客户反馈 || '',
  }))
}

/**
 * @param {object[]} questionnaireItems 官网问卷类条目
 * @param {object[]} callbackItems 投诉回访非10分条目
 * @param {Map<string, { needCustomerVisit?: boolean; needInternalTrace?: boolean }>} decisions
 * @param {'needCustomerVisit' | 'needInternalTrace'} flag
 * @param {object[]} [smsItems] 短信渠道条目（2026-12-20 设计 D7：传入时与勾选的官网行按
 *   「客户 × 产品 × 月份」合并，身份用 q: 键；不传时行为与原来完全一致）
 */
export function collectFollowupExportRows(questionnaireItems, callbackItems, decisions, flag, smsItems = []) {
  const map = decisions instanceof Map ? decisions : new Map()
  const selectedQuestionnaire = []
  const selectedSms = []
  for (const item of questionnaireItems || []) {
    if (map.get(toQuestionnaireFollowupRow(item).itemKey)?.[flag]) selectedQuestionnaire.push(item)
  }
  for (const item of smsItems || []) {
    if (map.get(toQuestionnaireFollowupRow(item).itemKey)?.[flag]) selectedSms.push(item)
  }
  // 官网行与短信行合并成「客户 × 产品 × 月份」一条；投诉回访条目不参与合并
  const selected = mergeFollowupEntries([...selectedQuestionnaire, ...selectedSms])
  for (const item of callbackItems || []) {
    const row = toCallbackNonTenFollowupRow(item)
    if (map.get(row.itemKey)?.[flag]) selected.push(row)
  }
  return selected
}

export function followupTableFilename(filenamePrefix, scopeLabel = '当前范围') {
  const datePart = new Date().toISOString().slice(0, 10)
  const safeScope = String(scopeLabel || '当前范围').replace(/[\\/:*?"<>|]+/g, '-')
  return `${filenamePrefix}-${safeScope}-${datePart}.xlsx`
}

/** 明细表 sheet 名（设计 §3.3）；键为来源分组类型 */
const SOURCE_DETAIL_SHEET_NAMES = /** @type {Record<string, string>} */ ({
  questionnaire: '官网问卷类',
  callback: '投诉处理-电话回访',
  sms: '短信渠道',
})

/** 各来源明细表的列（不含「所属条目」；该列固定追加在最后） */
const SOURCE_DETAIL_COLUMNS = /** @type {Record<string, Array<[string, (r: any) => unknown]>>} */ ({
  questionnaire: [
    ['问卷名', (r) => r.surveyName || ''],
    ['填答时间', (r) => r.createdAt || ''],
    ['反馈原因', (r) => (r.feedbackReasons || []).join('；')],
    ['产品规格', (r) => r.sourceProductName || ''],
  ],
  callback: [
    ['回访工单编号', (r) => r.followUpTicketId || ''],
    ['原工单编号', (r) => r.originalTicketId || ''],
    ['不满原因', (r) => r.lowScoreReason || ''],
    ['产品规格', (r) => r.sourceProductName || ''],
  ],
  sms: [
    ['问卷场景', (r) => r.scene || ''],
    ['客户回复时间', (r) => r.createdAt || ''],
    ['反馈原因', (r) => (r.feedbackReasons || []).join('；')],
    ['产品规格', (r) => r.sourceProductName || ''],
  ],
})

/**
 * 「所属条目」文本：客户 + 产品 + 月份，用于对应主表行（清单按月分行后同客户同产品有多行，必须带月份）。
 * @param {SourceOwner} owner
 */
function sourceDetailOwnerLabel(owner) {
  return [owner?.customerName, owner?.productName, owner?.importMonth]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join(' / ')
}

/**
 * 把多条主表行的来源分组合并成按来源分表的明细行（2026-12-19 设计 §3.3 方案 3，批次 E5）。
 * 纯函数：输入每行的「所属条目 + 分组」，输出 { sheetName, rows } 列表；不涉及的来源不出表（D12）。
 *
 * @param {ReadonlyArray<{
 *   owner: { customerName?: string, productName?: string, importMonth?: string },
 *   groups: import('./sourceRecordDetails.js').SourceRecordGroup[],
 * }>} entries 每条主表行一项
 * @returns {Array<{ sheetName: string, rows: Array<Record<string, string>> }>}
 */
export function buildSourceDetailSheets(entries) {
  /** @type {Record<string, Array<Record<string, string>>>} */
  const bySource = {}
  for (const entry of entries || []) {
    const ownerLabel = sourceDetailOwnerLabel(entry?.owner)
    for (const group of entry?.groups || []) {
      const columns = SOURCE_DETAIL_COLUMNS[group.sourceType]
      if (!columns) continue
      const bucket = (bySource[group.sourceType] ||= [])
      for (const record of group.records) {
        /** @type {Record<string, string>} */
        const row = {}
        for (const [title, pick] of columns) row[title] = String(pick(record) ?? '')
        row['所属条目'] = ownerLabel
        bucket.push(row)
      }
    }
  }
  const sheets = []
  for (const sourceType of SOURCE_RECORD_GROUP_ORDER) {
    const rows = bySource[sourceType]
    if (rows?.length) sheets.push({ sheetName: SOURCE_DETAIL_SHEET_NAMES[sourceType], rows })
  }
  return sheets
}

/** 明细行所属的主表行身份（客户 + 产品 + 月份），与 sourceDetailOwnerLabel 的入参同形 */
/** @typedef {{ customerName?: string, productName?: string, importMonth?: string }} SourceOwner */

/**
 * 为主表行构造明细表：收集各行 sourceRecordIds 的并集，一次请求取分组，再按 id 归属到主表行。
 * 清单按月分行后一条原始记录只属于同一个月的那一行，所以按 id 归属是唯一的。
 * @param {ReadonlyArray<{ sourceRecordIds?: string[], 客户名称?: string, 产品名称?: string, 数据月份?: string }>} rows
 * @param {(recordIds: string[]) => Promise<{ groups: import('./sourceRecordDetails.js').SourceRecordGroup[] }>} fetchGroups
 *   请求封装（resolvePostUseSourceRecords），注入便于测试
 * @returns {Promise<Array<{ sheetName: string, rows: Array<Record<string, string>> }>>}
 */
export async function buildSourceDetailSheetsForRows(rows, fetchGroups) {
  const ownerById = new Map()
  for (const row of rows || []) {
    const owner = { customerName: row?.客户名称, productName: row?.产品名称, importMonth: row?.数据月份 }
    for (const id of normalizeSourceRecordIds(row?.sourceRecordIds)) {
      if (!ownerById.has(id)) ownerById.set(id, owner)
    }
  }
  if (!ownerById.size) return []
  const { groups } = await fetchGroups([...ownerById.keys()])
  // 把每个分组拆成「按所属条目」的子分组，同一来源内不同条目的行各自带「所属条目」
  /** @type {Map<SourceOwner, { owner: SourceOwner, groups: import('./sourceRecordDetails.js').SourceRecordGroup[] }>} */
  const entriesByOwner = new Map()
  for (const group of groups || []) {
    /** @type {Map<SourceOwner, typeof group.records>} */
    const recordsByOwner = new Map()
    for (const record of group.records) {
      const owner = (record.sourceRecordIds || []).map((id) => ownerById.get(id)).find(Boolean)
      if (!owner) continue
      const list = recordsByOwner.get(owner) || []
      list.push(record)
      recordsByOwner.set(owner, list)
    }
    for (const [owner, records] of recordsByOwner) {
      const entry = entriesByOwner.get(owner) || { owner, groups: [] }
      entry.groups.push({ sourceType: group.sourceType, records })
      entriesByOwner.set(owner, entry)
    }
  }
  return buildSourceDetailSheets([...entriesByOwner.values()])
}

/**
 * 构造回访邮件附件工作簿：主表 + （可选）按来源分的明细表。
 * @param {object[]} rows 主表行（collectFollowupExportRows 的产物）
 * @param {string} filenamePrefix 主表 sheet 名
 * @param {ReadonlyArray<{ sheetName: string, rows: Array<Record<string, string>> }>} [detailSheets]
 *   明细表（buildSourceDetailSheets 的产物）；不传时与原来完全一致
 */
export function buildFollowupTableWorkbook(rows, filenamePrefix, detailSheets = []) {
  const exportRows = buildFollowupTableExportRows(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      exportRows.length ? exportRows : [{ 提示: `当前范围内暂无${filenamePrefix}记录` }],
    ),
    filenamePrefix,
  )
  for (const sheet of detailSheets || []) {
    if (!sheet?.rows?.length) continue
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet.rows), sheet.sheetName)
  }
  return wb
}

export function followupWorkbookToBase64(wb) {
  const bytes = new Uint8Array(XLSX.write(wb, { bookType: 'xlsx', type: 'array' }))
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function downloadFollowupTableExcel(rows, filenamePrefix, scopeLabel = '当前范围') {
  const wb = buildFollowupTableWorkbook(rows, filenamePrefix)
  downloadWorkbook(wb, followupTableFilename(filenamePrefix, scopeLabel))
}

/**
 * @param {{ itemKey?: string, sourceType?: string, sourceRecordIds?: string[], [key: string]: unknown }} row
 * @param {Map<string, { id: string; username: string }>} [assigneeMap] itemKey → assignee
 */
export function toJiraArchivePayload(row, assigneeMap) {
  const assignee = assigneeMap instanceof Map ? assigneeMap.get(row.itemKey) : undefined
  return {
    itemKey: row.itemKey,
    sourceType: row.sourceType,
    importMonth: row.数据月份 || '',
    customerName: row.客户名称 || '',
    customerCode: row.客户编码 || '',
    loginAccountName: row.登录账号名称 || '',
    productName: row.产品名称 || '',
    customerFeedback: row.客户反馈 || '',
    recommendedReason: row.recommendedReason || '',
    originalTicketId: row.相应投诉工单 || '',
    scoreSource: row.相应投诉工单 ? '投诉回访' : '',
    // 2026-12-18 设计 D9：来源原始记录 id（行对象自带；合并行 = 官网 ∪ 短信）
    sourceRecordIds: normalizeSourceRecordIds(row.sourceRecordIds),
    assigneeId: assignee?.id || '',
    assigneeName: assignee?.username || '',
  }
}
