import { DATA_SOURCE_LABELS } from '../../domain/enums.js'
import { recordDataDate } from '../../domain/insightPeriod.js'
import {
  TOPIC_BASELINE_MONTHS,
  TOPIC_RECENT_MONTHS,
  currentYearMonth,
  splitTopicRecommendWindow,
} from './period.js'
import { parseTopicSearchQuery } from './matchQuery.js'
import { isTicketSource } from '../importUtils.js'
import { getUrgencyLevel, isNegativeSentiment } from '../sentiment.js'
import { recordSourceType } from '../../snapshots/recordScope.js'
import {
  MAX_TOPIC_RECOMMEND_CANDIDATES,
  MAX_TOPIC_RECOMMENDATIONS,
  TOPIC_SCENARIO_LABELS,
  TOPIC_SOURCE_LABELS,
  TOPIC_TYPE_LABELS,
} from './constants.js'
import {
  customerIdentityKey,
  extractCustomerIdentity,
  normalizeIdentityText,
} from './customerIdentity.js'
import { filterRecordsForTopicRecommend } from './recommendScope.js'
import { KEYWORDS_RECALL_THRESHOLD, TOPIC_CLUSTER_MIN_RECORDS } from './llmTopicCluster.js'
import { FEEDBACK_REASON_PLACEHOLDERS } from '../postUseRating/reasonTaxonomy.js'
import { buildFeedbacksTicketFilterHref } from '../feedbackFilters.js'

const SKIP_PROBLEM_KEYS = new Set([
  '',
  '未识别',
  '未分类',
  '未识别环节',
  '未识别子环节',
  '未知环节',
  // 12-05 生产实证：SKIP 白名单缺「无法识别」变体 → 242 条占位记录聚成
  // 「共性问题 · 无法识别」假专题（problemType 列的占位输出形态）
  '无法识别',
  '未提供',
  // 同日生产实证：customerName 列占位「客户未提供」→ 194 条聚成
  // 「客户 · 客户未提供」假客户专题（isDirtyCustomerName 整词匹配走本表）
  '客户未提供',
  ...FEEDBACK_REASON_PLACEHOLDERS,
])
const OPEN_ACTION_STATUSES = new Set(['pending_evaluation', 'in_progress', 'suspended'])
const PHONE_NAME_RE = /^1\d{10}$/
const LONG_DIGIT_NAME_RE = /^\d{8,}$/

function compactText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

export function recordMonthKey(record) {
  const date = recordDataDate(record)
  return date ? date.slice(0, 7) : ''
}

export function recordProblemKey(record) {
  const key = compactText(
    record?.problemType
    || record?.feedbackReasonPrimary
    || (Array.isArray(record?.feedbackReasonTexts) ? record.feedbackReasonTexts[0] : '')
    || record?.journeyL1
    || '',
  )
  if (SKIP_PROBLEM_KEYS.has(key)) return ''
  return key
}

export function recordJourneyL2Key(record) {
  const key = compactText(record?.journeyL2)
  if (SKIP_PROBLEM_KEYS.has(key)) return ''
  return key
}

export function isDirtyCustomerName(name) {
  const text = compactText(name)
  if (!text) return false
  if (SKIP_PROBLEM_KEYS.has(text)) return true
  const compact = text.replace(/\s+/g, '')
  if (/^ydy_/i.test(compact)) return false
  return PHONE_NAME_RE.test(compact) || LONG_DIGIT_NAME_RE.test(compact)
}

/**
 * 客户身份整体脏值判定（12-05 生产实证）：编码与名称来自同一份导入数据的
 * 两列，「无/不涉及」类占位值编码非空会绕过仅查名称的旧检查。
 * 三段判据：①编码缺失 + 名称脏 → 身份不可信（旧保护，保留）；②编码存在 +
 * 编码脏（占位/手机号/纯数字长串）→ 编码列被占位值污染，身份不可信（12-05
 * 新增——「客户 · 无/不涉及」368 条假组即此形态）；③编码干净 → 按编码归组，
 * 名称仅展示（G-9 手机号名称先例）。
 * @param {{ customerCode?: string, customerName?: string }} identity
 */
export function isDirtyCustomerIdentity(identity) {
  const code = compactText(identity?.customerCode)
  if (!code) return isDirtyCustomerName(identity?.customerName)
  return isDirtyCustomerName(code)
}

export function recordProductName(record) {
  const name = compactText(record?.product || record?.productName || '')
  // 占位值不是产品（12-05 生产实证：「客户 · 无/不涉及」卡的「涉及 无/不涉及」
  // 与「跨 28 个产品」虚增来自此处未过滤占位值）——判据单源 FEEDBACK_REASON_PLACEHOLDERS
  if (SKIP_PROBLEM_KEYS.has(name)) return ''
  return name
}

export function isNegativeRecord(record) {
  if (isNegativeSentiment(record?.sentiment)) return true
  const score = Number(record?.ratingScore)
  return Number.isFinite(score) && score < 7
}

export function isDensityRecord(record) {
  const source = recordSourceType(record)
  if (isTicketSource(source)) return true
  const score = Number(record?.ratingScore)
  return Number.isFinite(score) && score !== 10
}

export function isHighSeverityRecord(record) {
  return record?.sentiment === 'strong_negative' || getUrgencyLevel(record) === 'high'
}

export function isKeyCustomerTier(tier) {
  return /金牌|银牌/.test(String(tier || ''))
}

function isFollowUpUnresolved(record) {
  const follow = record?.followUpSatisfaction
  if (!follow) return false
  if (follow.problemResolved === 'unresolved') return true
  const score = Number(follow.score)
  return Number.isFinite(score) && score < 7
}

function quoteFromRecord(record) {
  const text = compactText(
    record.customerQuote
    || record.painPoint
    || record.problemSummary
    || record.commentText
    || record.lowScoreReason
    || record.rawText
    || record.customerRequest
    || '',
  )
  if (!text) return null
  const ticketId = String(record.ticketId || record.originalTicketId || '').trim()
  return {
    ticketId,
    text: text.slice(0, 120),
    href: buildFeedbacksTicketFilterHref(ticketId),
    sourceLabel: TOPIC_SOURCE_LABELS[recordSourceType(record)] || DATA_SOURCE_LABELS[recordSourceType(record)] || recordSourceType(record),
  }
}

function collectQuotes(records, limit = 3) {
  const quotes = []
  for (const record of records || []) {
    if (quotes.length >= limit) break
    const quote = quoteFromRecord(record)
    if (quote) quotes.push(quote)
  }
  return quotes
}

function sourceCounts(records) {
  /** @type {Record<string, number>} */
  const counts = {}
  for (const record of records || []) {
    const type = recordSourceType(record)
    counts[type] = (counts[type] || 0) + 1
  }
  return counts
}

function uniqueRecords(records) {
  const seen = new Set()
  const out = []
  for (const record of records || []) {
    const id = String(record?.id || '')
    if (id && seen.has(id)) continue
    if (id) seen.add(id)
    out.push(record)
  }
  return out
}

function actionMatchesTopic(item, topic) {
  if (!OPEN_ACTION_STATUSES.has(item?.status)) return false
  const blob = normalizeIdentityText([
    item.content,
    item.detail,
    item.productName,
    item.insightTheme,
    item.problemTypeSnapshot,
  ].join(' '))
  const needles = [topic.problemKey, topic.product, topic.customerName, topic.customerCode]
    .map(normalizeIdentityText)
    .filter(Boolean)
  return needles.some((needle) => blob.includes(needle))
}

/**
 * @param {object[]} rows
 * @param {{ recent: string[], baseline: string[] }} window
 * @param {{ type: string, product?: string, problemKey?: string, customerName?: string, customerCode?: string }} topic
 * @param {object[]} [actionItems]
 */
export function analyzeTopicGroup(rows, window, topic, actionItems = []) {
  /** @type {Record<string, number>} */
  const monthCounts = {}
  const products = new Set()
  const sourceTypes = new Set()
  const negativeMonths = new Set()
  let negative = 0
  let highSeverity = 0
  let unresolvedFollowup = 0
  let keyCustomer = false

  const recentMonths = new Set(window.recent || [])
  let recentIssueCount = 0
  let recentNegativeCount = 0

  for (const record of rows || []) {
    const month = recordMonthKey(record)
    if (month) monthCounts[month] = (monthCounts[month] || 0) + 1
    const product = recordProductName(record)
    if (product) products.add(product)
    sourceTypes.add(recordSourceType(record))
    const inRecent = Boolean(month && recentMonths.has(month))
    if (inRecent && isDensityRecord(record)) recentIssueCount += 1
    if (isNegativeRecord(record)) {
      negative += 1
      if (month) negativeMonths.add(month)
      if (inRecent) recentNegativeCount += 1
    }
    if (isHighSeverityRecord(record)) highSeverity += 1
    if (isFollowUpUnresolved(record)) unresolvedFollowup += 1
    if (isKeyCustomerTier(extractCustomerIdentity(record).customerTier)) keyCustomer = true
  }

  const recentCount = (window.recent || []).reduce((sum, month) => sum + (monthCounts[month] || 0), 0)
  const baselineCount = (window.baseline || []).reduce((sum, month) => sum + (monthCounts[month] || 0), 0)
  const recentLen = Math.max((window.recent || []).length, 1)
  const baselineLen = Math.max((window.baseline || []).length, 1)
  const recentAvg = recentCount / recentLen
  const baselineAvg = baselineCount / baselineLen
  const worseningRatio = baselineAvg > 0 ? recentAvg / baselineAvg : 0
  const monthCount = Object.keys(monthCounts).length
  const hasTicket = [...sourceTypes].some((type) => isTicketSource(type))
  const hasPostUse = [...sourceTypes].some((type) => type === 'post_use_rating')
  const unresolvedAction = (actionItems || []).some((item) => actionMatchesTopic(item, topic))

  /** @type {string[]} */
  const scenarios = []
  if (monthCount >= 3 && recentCount > 0) scenarios.push('chronic')
  // worsening 基线下限（12-05 拍板 Phase 0）：基线月均 < 1 条时倍数无意义
  //（生产实据：「近期月均约为基线的 221.3 倍」来自基线 0.45 条/月）——
  // 基线过低不算「加重」，该场景归 emerging 承接
  if (recentCount >= 3 && baselineAvg >= 1 && recentAvg >= baselineAvg * 1.5) scenarios.push('worsening')
  if (baselineCount <= 1 && recentCount >= 3) scenarios.push('emerging')
  if (products.size >= 2 && rows.length >= 3) scenarios.push('cross_product')
  if (topic.type === 'customer' && (negative >= 3 || negativeMonths.size >= 2)) scenarios.push('customer_persistent')
  if (keyCustomer) scenarios.push('key_customer')
  if (hasTicket && hasPostUse) scenarios.push('cross_source')
  if (highSeverity >= 2) scenarios.push('high_severity')
  if (unresolvedFollowup > 0 || unresolvedAction) scenarios.push('unresolved')

  const worseningBoost = scenarios.includes('worsening') ? Math.max(0, worseningRatio - 1) : 0
  const recentIssueAvg = recentIssueCount / recentLen
  const recentNegativeAvg = recentNegativeCount / recentLen
  const score = (
    Math.log1p(recentIssueAvg) * 10
    + Math.log1p(recentNegativeAvg) * 12
    + monthCount * 3
    + worseningBoost * 8
    + Math.max(0, products.size - 1) * 4
    + (scenarios.includes('cross_source') ? 5 : 0)
    + (scenarios.includes('key_customer') ? 4 : 0)
    + (scenarios.includes('unresolved') ? 3 : 0)
    + (scenarios.includes('high_severity') ? 2 : 0)
  )

  return {
    monthCounts,
    monthCount,
    recentCount,
    baselineCount,
    recentAvg,
    baselineAvg,
    worseningRatio,
    products: [...products],
    sourceTypes: [...sourceTypes],
    negative,
    highSeverity,
    unresolvedFollowup,
    unresolvedAction,
    keyCustomer,
    recentIssueCount,
    recentNegativeCount,
    recentIssueAvg,
    recentNegativeAvg,
    scenarios,
    score,
  }
}

function sourceCoverageReason(records) {
  const labels = [...new Set((records || []).map(recordSourceType))]
    .map((type) => TOPIC_SOURCE_LABELS[type] || DATA_SOURCE_LABELS[type] || type)
  if (labels.length >= 2) return `跨 ${labels.join('、')}`
  if (labels.length === 1) return `来源为${labels[0]}`
  return ''
}

function ruleWhyNow(analysis, records) {
  const bits = []
  if (analysis.scenarios.includes('chronic')) bits.push(`覆盖 ${analysis.monthCount} 个月且近期仍在发生`)
  if (analysis.scenarios.includes('worsening')) {
    bits.push(`近期月均约为基线的 ${analysis.worseningRatio.toFixed(1)} 倍`)
  }
  if (analysis.scenarios.includes('emerging')) bits.push('基线几乎未见，近期集中出现')
  if (analysis.scenarios.includes('customer_persistent')) {
    bits.push(`${analysis.negative} 条负向/低分`)
  } else if (analysis.negative) {
    bits.push(`负向/低分 ${analysis.negative} 条`)
  }
  if (analysis.scenarios.includes('cross_product')) bits.push(`跨 ${analysis.products.length} 个产品`)
  const coverage = sourceCoverageReason(records)
  if (coverage) bits.push(coverage)
  if (analysis.scenarios.includes('unresolved')) bits.push('系统内仍有未闭环信号')
  if (!bits.length) bits.push(`${records.length} 条相关记录`)
  return `${bits.join('，')}。`
}

function decorateCard(card, rows, analysis, periodLabel) {
  const quotes = collectQuotes(rows)
  const countsBySource = sourceCounts(rows)
  const count = rows.length
  return {
    ...card,
    typeLabel: TOPIC_TYPE_LABELS[card.type] || card.type,
    intro: card.intro,
    whyNow: ruleWhyNow(analysis, rows),
    sourceHint: periodLabel || '近6个月系统数据',
    sampleSize: count,
    sourceTypes: analysis.sourceTypes,
    sourceTypeLabels: analysis.sourceTypes.map((type) => TOPIC_SOURCE_LABELS[type] || DATA_SOURCE_LABELS[type] || type),
    countsBySource,
    evidenceQuotes: quotes,
    periodLabel: periodLabel || '近6个月',
    scenarios: analysis.scenarios,
    scenarioLabels: analysis.scenarios.map((key) => TOPIC_SCENARIO_LABELS[key] || key),
    score: analysis.score,
    monthCounts: analysis.monthCounts,
    recentCount: analysis.recentCount,
    baselineCount: analysis.baselineCount,
    negative: analysis.negative,
    products: analysis.products,
    unresolvedFollowup: analysis.unresolvedFollowup,
    unresolvedAction: analysis.unresolvedAction,
    records: rows,
    priority: analysis.score >= 20 || analysis.scenarios.includes('worsening') || analysis.scenarios.includes('chronic')
      ? 'high'
      : 'medium',
  }
}

function customerGroups(records) {
  /** @type {Map<string, { identity: ReturnType<typeof extractCustomerIdentity>, rows: object[] }>} */
  const grouped = new Map()
  for (const record of records || []) {
    const identity = extractCustomerIdentity(record)
    const key = customerIdentityKey(identity)
    if (!key) continue
    // 编码与名称是同一份导入数据的两列占位值（12-05 生产实证：「无/不涉及」编码
    // 非空绕过旧检查 → 368 条互不相关记录归到假客户名下）。编码也必须过脏值检查，
    // 编码脏则整条记录的身份不可信，跳过。
    if (isDirtyCustomerIdentity(identity)) continue
    const current = grouped.get(key) || { identity, rows: [] }
    current.rows.push(record)
    grouped.set(key, current)
  }
  return [...grouped.values()]
}

function groupedByProductAndKey(records, keyOf) {
  /** @type {Map<string, { product: string, problem: string, idKind?: string, rows: object[] }>} */
  const grouped = new Map()
  for (const record of records || []) {
    const product = recordProductName(record)
    const problem = keyOf(record)
    if (!product || !problem) continue
    const mapKey = `${product}::${problem}`
    const current = grouped.get(mapKey) || { product, problem, rows: [] }
    current.rows.push(record)
    grouped.set(mapKey, current)
  }
  return [...grouped.values()]
}

function groupedByKey(records, keyOf) {
  /** @type {Map<string, { problem: string, idKind?: string, rows: object[] }>} */
  const grouped = new Map()
  for (const record of records || []) {
    const problem = keyOf(record)
    if (!problem) continue
    const current = grouped.get(problem) || { problem, rows: [] }
    current.rows.push(record)
    grouped.set(problem, current)
  }
  return [...grouped.values()]
}

function productIssueGroups(records) {
  return groupedByProductAndKey(records, recordProblemKey)
}

function commonIssueGroups(records) {
  return groupedByKey(records, recordProblemKey)
}

function journeyL2ProductGroups(records) {
  return groupedByProductAndKey(records, recordJourneyL2Key).map((group) => ({ ...group, idKind: 'l2' }))
}

function journeyL2CommonGroups(records) {
  return groupedByKey(records, recordJourneyL2Key).map((group) => ({ ...group, idKind: 'l2' }))
}

function buildCustomerCard(group, window, periodLabel, actionItems) {
  const name = group.identity.customerName || group.identity.customerCode || '未命名客户'
  const topic = {
    id: `customer:${customerIdentityKey(group.identity)}`,
    type: 'customer',
    title: `客户 · ${name}`,
    customerCode: group.identity.customerCode,
    customerName: group.identity.customerName,
    query: name,
  }
  const analysis = analyzeTopicGroup(group.rows, window, topic, actionItems)
  const products = analysis.products.slice(0, 3).join('、')
  const count = group.rows.length
  const keyCustomer = analysis.keyCustomer
  if (!(count >= 2 || (analysis.negative >= 1 && keyCustomer))) return null
  return decorateCard({
    ...topic,
    intro: `${periodLabel || '近6个月'}该客户相关反馈 ${count} 条${products ? `，涉及 ${products}` : ''}。`,
  }, group.rows, analysis, periodLabel)
}

function buildProductIssueCard(group, window, periodLabel, actionItems) {
  if (group.rows.length < 2) return null
  const l2 = group.idKind === 'l2'
  const topic = {
    id: l2 ? `product:${group.product}:l2:${group.problem}` : `product:${group.product}:${group.problem}`,
    type: 'product_issue',
    title: `${group.product} · ${group.problem}`,
    product: group.product,
    problemKey: group.problem,
    query: group.problem,
  }
  const analysis = analyzeTopicGroup(group.rows, window, topic, actionItems)
  return decorateCard({
    ...topic,
    intro: `${periodLabel || '近6个月'}「${group.product}」上「${group.problem}」出现 ${group.rows.length} 条。`,
  }, group.rows, analysis, periodLabel)
}

function buildCommonIssueCard(group, window, periodLabel, actionItems) {
  const products = new Set(group.rows.map(recordProductName).filter(Boolean))
  if (products.size < 2 || group.rows.length < 3) return null
  const l2 = group.idKind === 'l2'
  const topic = {
    id: l2 ? `common:l2:${group.problem}` : `common:${group.problem}`,
    type: 'common_issue',
    title: `共性问题 · ${group.problem}`,
    problemKey: group.problem,
    query: group.problem,
  }
  const analysis = analyzeTopicGroup(group.rows, window, topic, actionItems)
  return decorateCard({
    ...topic,
    intro: `${periodLabel || '近6个月'}「${group.problem}」跨 ${products.size} 个产品出现 ${group.rows.length} 条。`,
  }, group.rows, analysis, periodLabel)
}

/**
 * 合并相似专题：并集记录并重算统计，保留主卡标题/类型。模型不能改数字。
 * @param {object[]} cards
 */
export function mergeRecommendCards(cards) {
  const list = (cards || []).filter(Boolean)
  if (!list.length) return null
  const primary = list[0]
  const rows = uniqueRecords(list.flatMap((card) => card.records || []))
  const toMonth = currentYearMonth()
  const window = splitTopicRecommendWindow(
    primary.periodToMonth || toMonth,
    { recentMonths: TOPIC_RECENT_MONTHS, baselineMonths: TOPIC_BASELINE_MONTHS },
  )
  const analysis = analyzeTopicGroup(rows, window, primary, [])
  analysis.scenarios = [...new Set(list.flatMap((card) => card.scenarios || []).concat(analysis.scenarios))]
  const mergedId = primary.id
  return decorateCard({
    ...primary,
    id: mergedId,
    mergeIds: list.slice(1).map((card) => card.id),
    intro: primary.intro,
  }, rows, analysis, primary.periodLabel)
}

/**
 * ============ 12-05 重设计：LLM 语义聚题三段（召回池 → 聚题 → 复算落卡）============
 * 设计背景：规则分组键（problemType 运营分类）与语义主题错位——专题名与引语两张皮
 * （生产实证）。专题定义权移交 LLM，但数字永不经过 LLM 之手：
 * 召回池选记录、LLM 只做语义聚题、落卡统计全部规则层复算。
 */

const CLUSTER_POOL_REPRESENTATIVES = 30
const CLUSTER_TOTAL_REPRESENTATIVES = 480
/** 每池保底代表数——小池（如「退订与释放」27 条）也必进 LLM 视野，消灭「整个主题因抽样消失」 */
const CLUSTER_POOL_MIN_REPRESENTATIVES = 3
/** 客户卡进池上限（12-06 拍板：客户卡是单客户聚合视角，与语义聚题目标错位——
 * 不排除但限 5 张，席位让给主题卡；实证 12-06：30 池中 16 客户卡占 51 代表 23%） */
const CLUSTER_CUSTOMER_POOL_LIMIT = 5

/**
 * Phase 1 召回池（12-06 全量池等比配额版）：全部规则候选池参与（不 slice 前 15），
 * 每池配额按池样本量等比分配（大池多给、小池至少 CLUSTER_POOL_MIN_REPRESENTATIVES 条），
 * 池间去重、总量锚定 CLUSTER_TOTAL_REPRESENTATIVES。
 * 实证背景（12-06 生产量测）：旧「前 15 池 × 每池 30」漏斗下，「退订与释放」(27 条)、
 * 「计费与账单」(17 条) 等小主题在 LLM 视野外整个消失；无 problemKey 记录（91%）
 * 依赖共性问题/旅程组卡的 records 覆盖。等比配额结构性消灭「整主题遗漏」。
 * 12-06 拍板：客户卡（type='customer'）按 score 排序最多 5 张进池。
 * @param {object[]} cards 规则候选卡（含 records）
 * @param {object[]} allRecords 全量过滤后记录（id 索引用）
 * @returns {Array<{ id: string, product: string, problemKey: string, quote: string }>}
 */
export function buildClusterRepresentatives(cards, allRecords) {
  // allRecords 是自由形态反馈记录（id/product 等动态字段）——any 注解放行
  const byId = new Map((/** @type {any[]} */ (allRecords || [])).map((row) => [String(row?.id || ''), row]))
  const seen = new Set()
  /** @type {Array<{ id: string, product: string, problemKey: string, quote: string }>} */
  const out = []
  // cards 是自由形态推荐卡（score/sampleSize/records 动态字段）——any 注解放行比较访问
  const sortedCards = /** @type {any[]} */ (cards || [])
    .sort((a, b) => (b.score - a.score) || (b.sampleSize - a.sampleSize))
  // 12-06 拍板：客户卡限 5 张进池——按 score 排序取前 5，其余让位主题卡
  let customerTaken = 0
  const poolCards = sortedCards.filter((card) => {
    if (card?.type !== 'customer') return true
    customerTaken += 1
    return customerTaken <= CLUSTER_CUSTOMER_POOL_LIMIT
  })
  const totalSample = poolCards.reduce((sum, card) => sum + (Number(card.sampleSize) || 0), 0)
  // 等比配额：池占比 × 总量，保底 CLUSTER_POOL_MIN_REPRESENTATIVES，上限 CLUSTER_POOL_REPRESENTATIVES
  const quotaFor = (card) => {
    if (!totalSample) return CLUSTER_POOL_MIN_REPRESENTATIVES
    const share = (Number(card.sampleSize) || 0) / totalSample
    return Math.max(
      CLUSTER_POOL_MIN_REPRESENTATIVES,
      Math.min(CLUSTER_POOL_REPRESENTATIVES, Math.round(share * CLUSTER_TOTAL_REPRESENTATIVES)),
    )
  }
  for (const card of poolCards) {
    if (out.length >= CLUSTER_TOTAL_REPRESENTATIVES) break
    const quota = quotaFor(card)
    // 池内代表选择：负向/加急优先，其次跨月分布
    const rows = [...(card.records || [])]
    const cardMonths = new Set(rows.map((r) => recordMonthKey(r)))
    const scored = rows.map((row) => {
      let weight = 0
      if (isNegativeRecord(row)) weight += 2
      if (isHighSeverityRecord(row)) weight += 3
      if (cardMonths.size > 1 && recordMonthKey(row)) weight += 1
      return { row, weight }
    }).sort((a, b) => b.weight - a.weight)
    let takenForCard = 0
    for (const { row } of scored) {
      if (out.length >= CLUSTER_TOTAL_REPRESENTATIVES || takenForCard >= quota) break
      const id = String(row?.id || '')
      if (!id || seen.has(id) || !byId.has(id)) continue
      seen.add(id)
      takenForCard += 1
      out.push({
        id,
        product: recordProductName(row),
        problemKey: recordProblemKey(row),
        quote: compactText(row.customerQuote || row.painPoint || row.problemSummary || row.commentText || row.lowScoreReason || row.rawText || row.customerRequest || '').slice(0, 200),
      })
    }
  }
  return out
}

/**
 * Wave3 ② keywords 召回闸门复算（落卡侧）：对题内记录按代表同款文本口径
 * （compactText(customerQuote || ... || rawText)）实测召回率，≥50% 才保留
 * keywords（出双版本资格）；不达标清空（只保样本版，卡本身不丢）。
 * @param {{ keywords?: string[] }} topic
 * @param {any[]} rows 题内已解析记录（与聚题侧 quote 口径同源）
 */
function gateKeywordsForCard(topic, rows) {
  const keywords = Array.isArray(topic?.keywords) ? topic.keywords.map(String).filter(Boolean) : []
  if (!keywords.length || !rows.length) return []
  let hit = 0
  for (const row of rows) {
    const quote = compactText(row?.customerQuote || row?.painPoint || row?.problemSummary || row?.commentText || row?.lowScoreReason || row?.rawText || row?.customerRequest || '')
    if (keywords.some((word) => quote.includes(word))) hit += 1
  }
  return hit / rows.length >= KEYWORDS_RECALL_THRESHOLD ? keywords : []
}

/**
 * Phase 3 复算落卡：按 LLM 指派的记录集全量重算统计（数字不经过 LLM）。
 * Wave3 ② keywords 闸门接线：keywords 对题内记录原话复算召回 ≥50% 才落卡——
 * 「关键词连自己题的代表都召不回一半，拿去扫全量必然跑偏，宁缺毋滥，
 * 该题只出样本版」（设计文档 §4 拍板）。不达标卡落 keywords: []。
 * @param {{ title: string, angle: string, recordIds: string[], keywords?: string[] }} topic LLM 聚题产物
 * @param {object[]} allRecords 全量过滤后记录
 * @param {{ recent: string[], baseline: string[] }} window
 * @param {string} periodLabel
 * @param {object[]} actionItems
 */
export function buildLlmTopicCard(topic, allRecords, window, periodLabel, actionItems) {
  // allRecords 是自由形态反馈记录（id 为聚题指派引用键）——any 注解放行
  const byId = new Map((/** @type {any[]} */ (allRecords || [])).map((row) => [String(row?.id || ''), row]))
  const rows = (topic.recordIds || []).map((id) => byId.get(String(id))).filter(Boolean)
  if (rows.length < TOPIC_CLUSTER_MIN_RECORDS) return null
  const products = new Set(rows.map(recordProductName).filter(Boolean))
  const type = products.size <= 1 ? 'product_issue' : 'common_issue'
  const product = products.size === 1 ? [...products][0] : ''
  const card = {
    id: `llm:${topic.title}`,
    type,
    title: topic.title,
    product,
    problemKey: '',
    query: topic.title,
    llmGenerated: true,
    angle: topic.angle || '',
    // Wave3 ②：召回闸门复算（与聚题侧 buildClusterRepresentatives 同款文本口径）
    keywords: gateKeywordsForCard(topic, rows),
  }
  const analysis = analyzeTopicGroup(rows, window, card, actionItems)
  const intro = topic.angle
    ? `${periodLabel || '近6个月'}${product ? `「${product}」` : ''}「${topic.title}」相关反馈 ${rows.length} 条。`
    : `${periodLabel || '近6个月'}「${topic.title}」相关反馈 ${rows.length} 条。`
  return decorateCard({ ...card, intro }, rows, analysis, periodLabel)
}

/**
 * 组装最终推荐列表：LLM 卡在前（llmGenerated 徽标）+ 规则卡记录重叠 ≥50% 过滤后补位。
 * @param {object[]} llmCards
 * @param {object[]} ruleCards
 * @param {number} limit
 */
export function assembleRecommendCards(llmCards, ruleCards, limit = MAX_TOPIC_RECOMMENDATIONS) {
  // 推荐卡是自由形态对象（recordIds 为聚题指派产物）——any 注解放行
  // 12-06 拍板：规则卡从主位撤下、仅作补位 ≤5 张（LLM 25 题 + 补位 5 = 面板 30）；
  // LLM 失败降级路径不经过本函数（调度器直接用规则卡作底线产物），补位收紧不影响降级底线。
  const RULE_FILLER_LIMIT = 5
  const llmIds = new Set((llmCards || []).flatMap((card) => ((/** @type {any} */ (card)).recordIds || []).map(String)))
  const fillers = (ruleCards || []).filter((card) => {
    const ids = ((/** @type {any} */ (card)).recordIds || []).map(String)
    if (!ids.length) return true
    const overlap = ids.filter((id) => llmIds.has(id)).length
    return overlap / ids.length < 0.5
  })
  return [...(llmCards || []), ...fillers.slice(0, RULE_FILLER_LIMIT)].slice(0, limit)
}

/**
 * @param {{
 *   records?: object[],
 *   periodLabel?: string,
 *   toMonth?: string,
 *   actionItems?: object[],
 *   candidateLimit?: number,
 *   limit?: number,
 *   tracedIndex?: import('./tracedCustomers.js').TracedCustomerIndex | null,
 * }} [input]
 */
export function recommendTopics(input = {}) {
  const records = filterRecordsForTopicRecommend(
    Array.isArray(input.records) ? input.records : [],
    input.tracedIndex,
  )
  const periodLabel = input.periodLabel || '近6个月'
  const toMonth = input.toMonth || currentYearMonth()
  const actionItems = Array.isArray(input.actionItems) ? input.actionItems : []
  const candidateLimit = input.candidateLimit ?? MAX_TOPIC_RECOMMEND_CANDIDATES
  const window = splitTopicRecommendWindow(toMonth)

  const cards = [
    ...customerGroups(records).map((group) => buildCustomerCard(group, window, periodLabel, actionItems)),
    ...productIssueGroups(records).map((group) => buildProductIssueCard(group, window, periodLabel, actionItems)),
    ...journeyL2ProductGroups(records).map((group) => buildProductIssueCard(group, window, periodLabel, actionItems)),
    ...commonIssueGroups(records).map((group) => buildCommonIssueCard(group, window, periodLabel, actionItems)),
    ...journeyL2CommonGroups(records).map((group) => buildCommonIssueCard(group, window, periodLabel, actionItems)),
  ].filter(Boolean)

  const seen = new Set()
  const deduped = []
  for (const card of cards.sort((a, b) => (b.score - a.score) || (b.sampleSize - a.sampleSize))) {
    const key = `${card.type}:${card.title}`
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push({ ...card, periodToMonth: toMonth })
    if (deduped.length >= candidateLimit) break
  }
  if (input.limit != null) return deduped.slice(0, input.limit)
  return deduped
}

export function topRecommendCards(cards, limit = MAX_TOPIC_RECOMMENDATIONS) {
  return (cards || []).slice(0, limit)
}

/**
 * 用最新开放举措给已有卡补打 / 去掉未闭环，不重跑分组。
 * @param {object[]} cards
 * @param {object[]} [actionItems]
 */
export function applyUnresolvedOverlay(cards, actionItems = []) {
  return (cards || []).map((card) => {
    const unresolvedAction = (actionItems || []).some((item) => actionMatchesTopic(item, card))
    const unresolvedFollowup = Number(card.unresolvedFollowup) > 0
    const unresolved = unresolvedFollowup || unresolvedAction
    const scenarios = [...(card.scenarios || [])]
    const had = scenarios.includes('unresolved')
    if (unresolved === had && Boolean(card.unresolvedAction) === unresolvedAction) return card
    const nextScenarios = scenarios.filter((key) => key !== 'unresolved')
    if (unresolved) nextScenarios.push('unresolved')
    let score = Number(card.score) || 0
    if (unresolved && !had) score += 3
    if (!unresolved && had) score -= 3
    return {
      ...card,
      unresolvedAction,
      scenarios: nextScenarios,
      scenarioLabels: nextScenarios.map((key) => TOPIC_SCENARIO_LABELS[key] || key),
      score,
      priority: score >= 20 || nextScenarios.includes('worsening') || nextScenarios.includes('chronic')
        ? 'high'
        : 'medium',
    }
  })
}

/**
 * 写入推荐缓存时去掉工单全文。
 * @param {object[]} cards
 */
export function compactRecommendCardsForCache(cards) {
  return (cards || []).map((card) => {
    const { records, ...rest } = card
    return {
      ...rest,
      recordIds: (Array.isArray(records) ? records : []).map((row) => row?.id).filter(Boolean),
    }
  })
}

/**
 * @param {string} query
 * @param {{ type?: string }} [options]
 */
export function topicFromUserQuery(query, options = {}) {
  const text = String(query || '').trim()
  if (!text) return null
  const type = options.type || 'common_issue'
  const parsed = type === 'customer' ? null : parseTopicSearchQuery(text)
  return {
    id: `custom:${type}:${text}`,
    type,
    title: text,
    query: text,
    customerName: type === 'customer' ? text : undefined,
    product: type === 'customer' ? undefined : (parsed?.productName || undefined),
    problemKey: type === 'customer' ? undefined : (parsed?.problemText || parsed?.tokens.filter((token) => !parsed.productTokens.includes(token)).join('') || text),
    matchLayers: type === 'customer' ? undefined : parsed?.layers,
    whyNow: '用户指定专题',
    sourceHint: '用户新建',
    sampleSize: 0,
    sourceTypes: [],
    priority: 'medium',
    typeLabel: TOPIC_TYPE_LABELS[type] || type,
    scenarios: [],
    scenarioLabels: [],
  }
}
