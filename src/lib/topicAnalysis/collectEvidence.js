import { DATA_SOURCE_LABELS } from '../../domain/enums.js'
import {
  MAX_TOPIC_QUOTES,
  MAX_TOPIC_SOURCES,
  TOPIC_SOURCE_LABELS,
} from './constants.js'
import {
  customerIdentityKey,
  customerMatchNote,
  extractCustomerIdentity,
  identityMatchesCustomerTopic,
  matchCustomerIdentity,
  normalizeIdentityText,
  recordMatchesCustomerTopic,
} from './customerIdentity.js'
import { recordSourceType } from '../../snapshots/recordScope.js'
import { blobMatchesTopicQuery, parseTopicMatchInput, formatTopicMatchLayers } from './matchQuery.js'
import { clipPhrase } from '../postUseRating/reportV2Model.js'
import { buildFeedbacksTicketFilterHref } from '../feedbackFilters.js'
import {
  analyzeTopicGroup,
  isHighSeverityRecord,
  isNegativeRecord,
  recordJourneyL2Key,
  recordMonthKey,
  recordProblemKey,
  recordProductName,
} from './recommendTopics.js'
import { shiftYearMonth } from '../../domain/insightPeriod.js'

/**
 * @param {string} value
 */
function compactText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

const OPEN_ACTION_STATUSES = new Set(['pending_evaluation', 'in_progress', 'suspended'])
const TERMINAL_ACTION_STATUSES = new Set(['completed', 'not_implemented', 'abnormal_terminated'])
const EXPECTATION_RE = /我以为|应该|不是说|承诺|宣传/

function monthRange(fromMonth, toMonth) {
  if (!/^\d{4}-\d{2}$/.test(fromMonth) || !/^\d{4}-\d{2}$/.test(toMonth) || fromMonth > toMonth) {
    return []
  }
  const out = []
  let month = fromMonth
  while (month <= toMonth && out.length < 24) {
    out.push(month)
    month = shiftYearMonth(month, 1) || ''
  }
  return out
}

function decisionWindow(period, matched) {
  const recordMonths = matched.map(recordMonthKey).filter(Boolean).sort()
  const all = monthRange(period?.fromMonth || recordMonths[0], period?.toMonth || recordMonths.at(-1))
  if (all.length >= 6) return { recent: all.slice(-4), baseline: all.slice(0, -4), all }
  if (all.length >= 3) {
    const split = Math.floor(all.length / 2)
    return { recent: all.slice(split), baseline: all.slice(0, split), all }
  }
  return { recent: [], baseline: [], all }
}

function distribution(records, keyOf) {
  const counts = new Map()
  for (const record of records) {
    const key = compactText(keyOf(record))
    if (key) counts.set(key, (counts.get(key) || 0) + 1)
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

function concentration(rows) {
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  const top = rows[0] || { name: '', count: 0 }
  const second = rows[1] || { name: '', count: 0 }
  const headShare = total ? top.count / total : 0
  const secondShare = total ? second.count / total : 0
  return {
    total,
    rows,
    top,
    second,
    headShare,
    secondShare,
    concentrated: total >= 5 && headShare >= 0.4 && top.count - second.count >= 2,
  }
}

function quoteText(record) {
  return compactText(
    record.customerQuote || record.painPoint || record.problemSummary || record.commentText
    || record.lowScoreReason || record.rawText || record.customerRequest,
  )
}

function quoteClusters(records) {
  const groups = new Map()
  for (const record of records) {
    const text = quoteText(record)
    if (!text) continue
    const action = text.match(/(申请|配置|创建|购买|使用|开通|删除|修改|访问|登录|查询|操作|提交|升级|续费|绑定|切换).{0,8}/)?.[0]
      || recordProblemKey(record)
      || recordJourneyL2Key(record)
    if (!action) continue
    const key = action.replace(/\s+/g, '').slice(0, 12)
    const current = groups.get(key) || { key, count: 0, recordIds: [] }
    current.count += 1
    if (record.id) current.recordIds.push(String(record.id))
    groups.set(key, current)
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'zh-CN'))
}

/**
 * P2 对比信号（PLAN-专题分析报告优化-实现计划.md）：把绝对数翻译成有参照系的对比。
 * 全部纯规则计算——数字由规则锁定，后续 LLM 判断层只翻译不发明。
 * @param {{ matched: object[], unmatched: object[], window: object, dimensions: object }} input
 */
const HIGH_VALUE_TIER_RE = /金牌|银牌/
const COMPARISON_BASELINE_MIN = 10

function monthAvgInWindow(records, bucket) {
  if (!records.length || !bucket?.length) return 0
  const bucketSet = new Set(bucket)
  const inBucket = records.filter((record) => bucketSet.has(recordMonthKey(record)))
  return inBucket.length / bucket.length
}

function negativeRate(records) {
  if (!records.length) return 0
  return records.filter(isNegativeRecord).length / records.length
}

function buildComparisons({ matched, unmatched, window, monthCounts }) {
  const topicProducts = new Set(
    matched.map((record) => recordProductName(record)).filter(Boolean),
  )
  const sameProductBaseline = unmatched.filter((record) => {
    const product = recordProductName(record)
    return product && topicProducts.has(product)
  })
  const recentAvg = monthAvgInWindow(matched, window.recent)
  const baselineRecentAvg = monthAvgInWindow(sameProductBaseline, window.recent)
  const baselineCount = sameProductBaseline.length
  // A-5 占比口径数据（12-05 拍板）：近期窗口内 专题条数 vs 同产品其他问题条数
  const recentSet = new Set(window.recent || [])
  const topicRecentCount = matched.filter((record) => recentSet.has(recordMonthKey(record))).length
  const baselineRecentCount = sameProductBaseline.filter((record) => recentSet.has(recordMonthKey(record))).length
  const productBaseline = {
    sampleSize: baselineCount,
    recentAvg: baselineRecentAvg,
    recentCount: baselineRecentCount,
    negativeRate: negativeRate(sameProductBaseline),
    sparse: baselineCount < COMPARISON_BASELINE_MIN,
  }

  const months = Object.keys(monthCounts).sort()
  // A-6 批量导入伪环比判据（12-05 真库实证）：payload 无业务日期字段，月份轴
  // 只能取 importMonth（导入批次归属月）——单月条数 ≥ 其余月份均值 10 倍且占
  // 窗口总量 ≥ 40% 判为导入尖峰；尖峰月与其后一月的环比行打 importBatchArtifact
  // 标，渲染层披露「断崖多为导入节奏而非业务变化」，不假装是真实趋势。
  const windowTotal = months.reduce((sum, month) => sum + (monthCounts[month] || 0), 0)
  const spikeMonth = (() => {
    if (months.length < 3) return ''
    for (const month of months) {
      const count = monthCounts[month] || 0
      const others = months.filter((m) => m !== month)
      const othersAvg = others.reduce((sum, m) => sum + (monthCounts[m] || 0), 0) / others.length
      if (othersAvg > 0 && count >= 10 * othersAvg && count / windowTotal >= 0.4) return month
    }
    return ''
  })()
  const momRows = []
  for (let i = Math.max(0, months.length - 3); i < months.length; i += 1) {
    const month = months[i]
    const prev = months[i - 1]
    if (!prev) continue
    const delta = (monthCounts[month] || 0) - (monthCounts[prev] || 0)
    momRows.push({
      month,
      prev,
      count: monthCounts[month] || 0,
      delta,
      importBatchArtifact: month === spikeMonth || prev === spikeMonth,
    })
  }

  const tiered = matched.filter((record) => HIGH_VALUE_TIER_RE.test(extractCustomerIdentity(record).customerTier))
  const distinctCustomers = new Set(
    matched.map((record) => customerIdentityKey(extractCustomerIdentity(record))).filter(Boolean),
  )
  const customerMix = {
    highValueCount: tiered.length,
    highValueRate: matched.length ? tiered.length / matched.length : 0,
    distinctCustomerCount: distinctCustomers.size,
  }

  const bySource = {}
  for (const record of matched) {
    const sourceType = recordSourceType(record)
    const row = bySource[sourceType] || (bySource[sourceType] = { count: 0, negative: 0 })
    row.count += 1
    if (isNegativeRecord(record)) row.negative += 1
  }
  const sourceResonance = {
    rows: Object.entries(bySource).map(([sourceType, row]) => ({
      sourceType,
      count: row.count,
      negative: row.negative,
      negativeRate: row.count ? row.negative / row.count : 0,
    })).sort((a, b) => b.count - a.count),
  }

  return {
    recentAvg,
    topicRecentCount,
    productBaseline,
    monthOverMonth: momRows,
    customerMix,
    sourceResonance,
  }
}

function buildSignalPack({ matched, unmatched = [], topic, actionItems, period }) {
  const window = decisionWindow(period, matched)
  const analysis = analyzeTopicGroup(matched, window, topic, actionItems)
  const savedScenarios = Array.isArray(topic.scenarios) ? topic.scenarios : []
  const scenarios = [...new Set([...savedScenarios, ...analysis.scenarios])]
  const dimensions = {
    problem: concentration(distribution(matched, recordProblemKey)),
    journeyL1: concentration(distribution(matched, (record) => record.journeyL1)),
    journeyL2: concentration(distribution(matched, recordJourneyL2Key)),
    requestScene: concentration(distribution(matched, (record) => record.requestScene)),
    resourcePool: concentration(distribution(matched, (record) => record.resourcePool)),
    productSpec: concentration(distribution(matched, (record) => record.productSpec)),
    source: concentration(distribution(matched, recordSourceType)),
    product: concentration(distribution(matched, recordProductName)),
  }
  const actionStatus = (actionItems || []).reduce((out, item) => {
    const status = String(item.status || '')
    if (OPEN_ACTION_STATUSES.has(status)) out.open.push(item)
    else if (TERMINAL_ACTION_STATUSES.has(status)) out.terminal.push(item)
    return out
  }, { open: [], terminal: [] })
  const quoteRows = matched.map(quoteText).filter(Boolean)
  const expectationCount = quoteRows.filter((text) => EXPECTATION_RE.test(text)).length
  const problem = dimensions.problem
  const splitSuggested = matched.length >= 5 && (
    (topic.type === 'common_issue' && (
      dimensions.product.rows.length < 2
      || dimensions.product.rows.slice(0, 2).some((product) => {
        const productRows = matched.filter((record) => recordProductName(record) === product.name)
        return concentration(distribution(productRows, recordProblemKey)).top.name !== problem.top.name
      })
    ))
    || (problem.rows.length >= 2 && problem.rows[0].count / problem.total < 0.5
      && problem.rows[0].count / problem.total >= 0.25
      && problem.rows[1].count / problem.total >= 0.25)
  )
  return {
    window,
    analysis: { ...analysis, scenarios },
    dimensions,
    comparisons: buildComparisons({
      matched,
      unmatched,
      window,
      monthCounts: analysis.monthCounts || {},
    }),
    inventory: {
      openCount: actionStatus.open.length,
      doneCount: actionStatus.terminal.filter((item) => item.status === 'completed').length,
      stoppedCount: actionStatus.terminal.filter((item) => item.status !== 'completed').length,
      open: actionStatus.open.slice(0, 3).map((item) => ({ id: item.id, title: item.content || item.detail || '未命名举措', status: item.status })),
    },
    sample: {
      total: matched.length,
      negative: matched.filter(isNegativeRecord).length,
      productCount: dimensions.product.rows.length,
      expectationRate: quoteRows.length ? expectationCount / quoteRows.length : 0,
      expectationCount,
      quoteCount: quoteRows.length,
    },
    quoteClusters: quoteClusters(matched).slice(0, 5),
    splitSuggested,
    painFragments: painFragments(matched),
    rootCauses: rootCauseRows(matched),
    highSeverity: matched.filter(isHighSeverityRecord).length,
    crossTabs: {
      problemByJourney: crossTab(matched, recordProblemKey, recordJourneyL2Key),
      problemByPool: crossTab(matched, recordProblemKey, (record) => compactText(record.resourcePool)),
      problemBySpec: crossTab(matched, recordProblemKey, (record) => compactText(record.productSpec)),
    },
  }
}

// 占位值过滤（真库 12-05 实证扩容）：「自动归档」(7)/「问题定位中」(2)/「无/不涉及」(6)/
// 「客户未提供信息/授权」(4) 此前漏网直入根因行与痛点统计。
const SKIP_CAUSE_RE = /待分析|未识别|无法识别|自动归档|问题定位中|无\/不涉及|客户未提供信息\/授权|^无$|^—$|^-$/

// rootCause 占位前缀剥离（真库 rootCauseReview 1581 条 / rootCause 152 条）：
// 「工单未定位到具体问题原因」是占位声明，后半句分两种——「仅记录…」是工单
// 内容描述（丢弃），「但涉及…/属于…/可能…」是机制线索（保留剩余部分）。
const ROOT_CAUSE_PLACEHOLDER_RE = /^工单未定位到[^\s，,。；;]*/
const ROOT_CAUSE_RESIDUAL_SKIP_RE = /^仅(记录|说明)/

/**
 * 根因文本占位净化：整句占位丢弃；占位前缀+事实残留保留残留部分。
 * @param {string} raw
 */
function normalizeRootCauseText(raw) {
  const text = compactText(raw)
  if (!text) return ''
  if (ROOT_CAUSE_PLACEHOLDER_RE.test(text)) {
    const residual = text.replace(ROOT_CAUSE_PLACEHOLDER_RE, '').replace(/^[，,。；;\s]+/, '')
    if (!residual || ROOT_CAUSE_RESIDUAL_SKIP_RE.test(residual)) return ''
    return clipPhrase(residual, 40)
  }
  return SKIP_CAUSE_RE.test(text) ? '' : clipPhrase(text, 40)
}

/**
 * 记录所属产品的字面 token 集（A-3 痛点过滤）：产品名与痛点同现时，
 * 产品字面词不该冒充「痛点高频片段」。取产品名全部连续汉字段，
 * 语义字段（痛点/根因）内出现即滤除。
 * @param {object} record
 */
function productTokensOf(record) {
  const name = recordProductName(record)
  if (!name) return new Set()
  return new Set((name.match(/[\u4e00-\u9fff]+/g) || []).filter((part) => part.length >= 2))
}

function painFragments(records) {
  const counts = new Map()
  for (const record of records) {
    const text = compactText(record.painPoint || record.problemSummary)
    if (!text || text.length < 4 || SKIP_CAUSE_RE.test(text)) continue
    // P0-③ 句读边界截断（11-20 复盘同型缺陷）：痛点片段以句读边界收尾，不腰斩成「这个问题很」形态
    const short = clipPhrase(text, 24)
    counts.set(short, (counts.get(short) || 0) + 1)
    for (const token of text.match(/[\u4e00-\u9fff]{4,8}/g) || []) {
      // A-3 痛点 token 滤产品名词（12-05 实证：弹性公网/公网IP 等产品字面词 4-8 字
      // 恰好命中 token 窗口，冒充痛点高频片段，buildChain 断裂点被「弹性公网」污染）
      if (productTokensOf(record).has(token)) continue
      counts.set(token, (counts.get(token) || 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .filter((row) => row.count >= 2 || row.name.length >= 8)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 6)
}

function rootCauseRows(records) {
  const counts = new Map()
  for (const record of records) {
    for (const raw of [record.rootCauseReview, record.rootCause]) {
      // P0-③ 句读边界截断 + 占位净化（normalizeRootCauseText 内完成，含前缀剥离）
      const text = normalizeRootCauseText(raw)
      if (!text) continue
      counts.set(text, (counts.get(text) || 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 5)
}

function crossTab(records, keyA, keyB) {
  const counts = new Map()
  for (const record of records) {
    const a = compactText(keyA(record))
    const b = compactText(keyB(record))
    if (!a || !b || SKIP_CAUSE_RE.test(a) || SKIP_CAUSE_RE.test(b)) continue
    const key = `${a}\0${b}`
    const prev = counts.get(key)
    if (prev) prev.count += 1
    else counts.set(key, { a, b, count: 1 })
  }
  return [...counts.values()]
    .sort((x, y) => y.count - x.count || x.a.localeCompare(y.a, 'zh-CN'))
    .slice(0, 8)
}

/**
 * 「请求节点：产品--菜单路径」是控制台路由路径，不是用户诉求——大量工单 rawText
 * 内嵌该前缀（真库实证 1489/2749），菜单字面词（如「退订/取消」）会污染专题关键词
 * 匹配（12-04 复盘：从退订菜单进来问 IP 冻结/外网不通的工单被误吸进退订专题）。
 * 匹配文本构造时剥除该段，语义字段（处理意见/原话）不受影响。
 * @param {any} record
 */
const REQUEST_NODE_PREFIX_RE = /客户标签：[^ ]*请求节点：[^ ]+?(?=\s*(?:工单标题|$))/g

function stripRequestNodePath(text) {
  return String(text || '').replace(REQUEST_NODE_PREFIX_RE, ' ')
}

function recordSearchText(record) {
  return [
    record.product,
    record.productName,
    record.problemType,
    record.journeyL1,
    record.journeyL2,
    record.requestScene,
    record.painPoint,
    record.problemSummary,
    stripRequestNodePath(record.customerRequest),
    stripRequestNodePath(record.rawText),
    stripRequestNodePath(record.commentText),
    stripRequestNodePath(record.lowScoreReason),
    record.ticketId,
    ...(Array.isArray(record.feedbackReasonTexts) ? record.feedbackReasonTexts.map(stripRequestNodePath) : []),
  ]
    .map(compactText)
    .filter(Boolean)
    .join(' ')
}

/**
 * @param {object} record
 * @param {object} topic
 */
export function recordMatchesTopic(record, topic) {
  if (!record || !topic) return false
  const type = topic.type
  if (type === 'customer') return recordMatchesCustomerTopic(record, topic)

  const parsed = parseTopicMatchInput(topic)
  const productHint = normalizeIdentityText(topic.product || parsed.productName)
  const product = normalizeIdentityText(record.product || record.productName)
  if (type === 'product_issue' && productHint && product) {
    const productOk = (
      product.includes(productHint)
      || productHint.includes(product)
      || parsed.productTokens.some((token) => product.includes(token) || token.includes(product))
    )
    if (!productOk) return false
  }

  const needle = parsed.needle
  if (!needle && !parsed.layers?.length) return type === 'product_issue' ? Boolean(productHint && product) : false
  return blobMatchesTopicQuery(recordSearchText(record), parsed)
}

/**
 * @param {object} record
 */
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
  const identity = extractCustomerIdentity(record)
  const sourceType = recordSourceType(record)
  const ticketId = String(record.ticketId || record.originalTicketId || '').trim()
  return {
    id: String(record.id || ticketId || text.slice(0, 12)),
    recordId: String(record.id || ''),
    ticketId,
    sourceType,
    sourceLabel: TOPIC_SOURCE_LABELS[sourceType] || DATA_SOURCE_LABELS[sourceType] || sourceType,
    product: String(record.product || record.productName || ''),
    customerName: identity.customerName,
    customerCode: identity.customerCode,
    text: clipPhrase(text, 280),
    href: buildFeedbacksTicketFilterHref(ticketId),
  }
}

/**
 * @param {object[]} visits
 * @param {object} topic
 */
function matchingVisits(visits, topic) {
  const parsed = parseTopicMatchInput(topic)
  return (visits || []).filter((visit) => {
    if (topic.type === 'customer') {
      return identityMatchesCustomerTopic(visit, topic)
    }
    const blob = [
      visit.productName,
      visit.customerName,
      visit.feedbackSummary,
      visit.visitResult,
      visit.internalConclusion,
    ].join(' ')
    if (topic.product && !normalizeIdentityText(blob).includes(normalizeIdentityText(topic.product))) return false
    if (!parsed.needle && !parsed.layers?.length) return true
    return blobMatchesTopicQuery(blob, parsed)
  })
}

/**
 * @param {{ topic: object, records?: object[], visits?: object[], actionItems?: object[], periodLabel?: string, period?: object }} input
 */
export function collectTopicEvidence(input) {
  const topic = input.topic
  const periodLabel = input.periodLabel || '当前周期'
  const matched = (input.records || []).filter((record) => recordMatchesTopic(record, topic))
  // P2 对比基线：同产品、未匹配本专题的记录（recordMatchesTopic 已消耗一遍，unmatched 是补集）
  const unmatched = (input.records || []).filter((record) => !recordMatchesTopic(record, topic))

  const countsBySource = {}
  const products = new Map()
  const problemTypes = new Map()
  const quotes = []
  const sources = []
  let matchMode = topic.type === 'customer' ? 'exact' : 'keyword'

  for (const record of matched) {
    const sourceType = recordSourceType(record)
    countsBySource[sourceType] = (countsBySource[sourceType] || 0) + 1
    const product = String(record.product || record.productName || '').trim()
    if (product) products.set(product, (products.get(product) || 0) + 1)
    const problem = String(record.problemType || '').trim()
    if (problem) problemTypes.set(problem, (problemTypes.get(problem) || 0) + 1)
    if (topic.type === 'customer') {
      const identity = extractCustomerIdentity(record)
      const mode = matchCustomerIdentity(identity, topic)
      if (mode === 'code') matchMode = 'code'
      else if (mode === 'name' && matchMode !== 'code') matchMode = 'name'
    }
    if (quotes.length < MAX_TOPIC_QUOTES) {
      const quote = quoteFromRecord(record)
      if (quote) quotes.push(quote)
    }
    if (sources.length < MAX_TOPIC_SOURCES) {
      const quote = quoteFromRecord(record)
      sources.push({
        id: String(record.id || ''),
        ticketId: String(record.ticketId || record.originalTicketId || ''),
        sourceType,
        sourceLabel: TOPIC_SOURCE_LABELS[sourceType] || DATA_SOURCE_LABELS[sourceType] || sourceType,
        product,
        customerName: extractCustomerIdentity(record).customerName,
        customerCode: extractCustomerIdentity(record).customerCode,
        summary: quote?.text || clipPhrase(compactText(record.painPoint || record.rawText), 160),
        href: buildFeedbacksTicketFilterHref(record.ticketId || record.originalTicketId),
      })
    }
  }

  const parsedMatch = topic.type === 'customer' ? null : parseTopicMatchInput(topic)
  const visits = matchingVisits(input.visits || [], topic).slice(0, 12)
  const actionItems = (input.actionItems || []).filter((item) => {
    const blob = [
      item.content,
      item.detail,
      item.productName,
      item.insightTheme,
      item.problemTypeSnapshot,
      ...(Array.isArray(item.linkedTicketIds) ? item.linkedTicketIds : []),
    ].join(' ')
    if (topic.type === 'customer') return true
    if (!parsedMatch?.needle && !parsedMatch?.layers?.length) return true
    return blobMatchesTopicQuery(blob, parsedMatch)
  }).slice(0, 12)
  const signalPack = buildSignalPack({
    matched,
    unmatched,
    topic,
    actionItems,
    period: input.period,
  })

  const gaps = []
  if (matched.length === 0) gaps.push('当前周期系统数据中未匹配到相关记录')
  const identified = matched.filter((record) => extractCustomerIdentity(record).customerName || extractCustomerIdentity(record).customerCode).length
  if (topic.type === 'customer' && matched.length && identified / matched.length < 0.3) {
    gaps.push('大量记录缺少客户名称/编码（疑似上游脱敏）')
  }
  if (visits.length === 0) gaps.push('系统内未见匹配的客服拜访/回访材料')
  if (actionItems.length === 0) gaps.push('系统内未见确立举措')

  return {
    topic,
    periodLabel,
    matchMode,
    matchNote: topic.type === 'customer' ? customerMatchNote(matchMode) : (
      formatTopicMatchLayers(parsedMatch?.layers)
        ? `分层匹配（层内或、层间且）：${formatTopicMatchLayers(parsedMatch.layers)}`
        : '按产品/问题关键词匹配（层内为或，层与层为且；允许拆开、中间夹字）'
    ),
    total: matched.length,
    // 阶段 C（12-05）：matched 全量 id 暴露——供报告生成链对匹配子集二次拉取
    // full 语料（list 投影裁掉 rawText/handlingText 等原文，LLM 深读需要）。
    matchedRecordIds: matched.map((record) => String(record.id || '')).filter(Boolean),
    countsBySource,
    products: [...products.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    problemTypes: [...problemTypes.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    quotes,
    sources,
    visits: visits.map((visit) => ({
      id: visit.id,
      customerName: visit.customerName || '',
      customerCode: visit.customerCode || '',
      productName: visit.productName || '',
      text: clipPhrase(compactText(visit.feedbackSummary || visit.visitResult || visit.internalConclusion), 280),
    })),
    actionItems: actionItems.map((item) => ({
      id: item.id,
      title: item.content || item.detail || '未命名举措',
      status: item.status || '',
      productName: item.productName || '',
    })),
    signalPack,
    gaps,
    evidenceIds: sources.map((row) => row.id).filter(Boolean),
  }
}
