/**
 * V2 证据采集（②章「客户在说什么」数据层）
 *
 * 与第一版 collectEvidence 的差异（新版拍板）：
 * - 只采②章所需：引语（quoteText 回退链吃到 rawText 原文）、来源共振、
 *   语义诉求簇（规则首版 + LLM 精选层后续接入）、未解决信号；
 * - matchedRecordIds 全量暴露（不裁 sources 上限）——供 matched 子集二次拉 full 语料；
 * - 根因/痛点消费走 normalize 层正确口径（占位剥离/产品名过滤）；
 * - 不在本层做「对比/环比」——那些是⑤章证据面板的活，且数字由规则层单独算。
 *
 * 匹配逻辑复用第一版单源（matchQuery/customerIdentity/recordScope）——
 * 「谁属于这个专题」的判据没有新旧版之分，分叉才是 bug。
 */
import {
  customerIdentityKey,
  customerMatchNote,
  extractCustomerIdentity,
  identityMatchesCustomerTopic,
  normalizeIdentityText,
  recordMatchesCustomerTopic,
} from '../customerIdentity.js'
import { recordSourceType } from '../../../snapshots/recordScope.js'
import { blobMatchesTopicQuery, parseTopicMatchInput, formatTopicMatchLayers } from '../matchQuery.js'
import { isNegativeRecord, recordMonthKey } from '../recommendTopics.js'
import {
  TOPIC_SOURCE_LABELS,
  MAX_TOPIC_QUOTES,
} from '../constants.js'
import { DATA_SOURCE_LABELS } from '../../../domain/enums.js'
import { buildFeedbacksTicketFilterHref } from '../../feedbackFilters.js'
import {
  clipPhraseV2,
  compactTextV2,
  normalizeRootCauseText,
  recordProblemKeyV2,
} from './normalize.js'

/** V2 记录问题键：口径②一步到位（journeyL1 不冒充问题类型，回退链尽则如实为空） */
export function recordProblemKey(record) {
  return recordProblemKeyV2(record)
}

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
    .map(compactTextV2)
    .filter(Boolean)
    .join(' ')
}

/**
 * 记录是否属于专题（判据单源：与第一版 recordMatchesTopic 同判据）。
 * @param {any} record
 * @param {any} topic
 */
export function recordMatchesTopic(record, topic) {
  if (!record || !topic) return false
  // 12-07 Wave4 迁移修复（V1 语义对齐）：customer 分支走 recordMatchesCustomerTopic
  // （内部 extractCustomerIdentity）——此前误传 record 给 identityMatchesCustomerTopic
  //（期望 identity 形态）→ v2 customer 专题 recordMatchesTopic 恒 false 的潜伏 bug。
  if (topic.type === 'customer') return recordMatchesCustomerTopic(record, topic)
  const parsed = parseTopicMatchInput(topic)
  const productHint = normalizeIdentityText(topic.product || parsed.productName)
  const product = normalizeIdentityText(record.product || record.productName)
  if (topic.type === 'product_issue' && productHint && product) {
    const productOk = (
      product.includes(productHint)
      || productHint.includes(product)
      || parsed.productTokens.some((token) => product.includes(token) || token.includes(product))
    )
    if (!productOk) return false
  }
  const needle = parsed.needle
  if (!needle && !parsed.layers?.length) return topic.type === 'product_issue' ? Boolean(productHint && product) : false
  return blobMatchesTopicQuery(recordSearchText(record), parsed)
}

/**
 * Wave3 ② 全量版 keywords 匹配：任一 keyword 命中记录原话即匹配（OR 语义）。
 * 产品域仍硬约束（product_issue 且 topic.product 非空时产品须相符）——
 * 与闸门复算同口径（quoteText 回退链吃到 rawText）。
 * @param {any} record
 * @param {any} topic
 */
export function recordMatchesKeywords(record, topic) {
  if (!record || !topic) return false
  const keywords = Array.isArray(topic.keywords) ? topic.keywords.map(String).filter(Boolean) : []
  if (!keywords.length) return false
  const quote = quoteText(record)
  if (!keywords.some((word) => quote.includes(word))) return false
  if (topic.type === 'product_issue' && topic.product) {
    const productHint = normalizeIdentityText(topic.product)
    const product = normalizeIdentityText(record.product || record.productName)
    if (productHint && product && !(
      product.includes(productHint)
      || productHint.includes(product)
    )) return false
  }
  return true
}

/** 引语回退链——最后吃到 rawText（C 段语料升级的关键：原文优先于摘要） */
export function quoteText(record) {
  return compactTextV2(
    record.customerQuote
    || record.painPoint
    || record.problemSummary
    || record.commentText
    || record.lowScoreReason
    || record.rawText
    || record.customerRequest
    || '',
  )
}

const EXPECTATION_RE = /我以为|应该|不是说|承诺|宣传/

/**
 * ②章语义诉求簇（规则首版）：按动作词 + 问题键聚合。
 * @param {any[]} records
 */
export function quoteClusters(records) {
  const groups = new Map()
  for (const record of records || []) {
    const text = quoteText(record)
    if (!text) continue
    const action = text.match(/(申请|配置|创建|购买|使用|开通|删除|修改|访问|登录|查询|操作|提交|升级|续费|绑定|切换).{0,8}/)?.[0]
      || recordProblemKey(record)
      || record.journeyL2
      || ''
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
 * 代表引述行（②章主菜）。
 * @param {any} record
 */
export function quoteFromRecord(record) {
  const text = quoteText(record)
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
    text: clipPhraseV2(text, 280),
    href: buildFeedbacksTicketFilterHref(ticketId),
  }
}

/**
 * ②章数据采集主入口。
 * @param {{ topic: any, records?: any[], visits?: any[], period?: any, skipTopicMatch?: boolean }} input
 */
/**
 * ②章数据采集主入口。
 * Wave3 ②：keywordsMode=true → 走全量版 keywords 匹配（聚题学出的检索词扫全量）。
 * @param {{ topic: any, records?: any[], visits?: any[], period?: any, skipTopicMatch?: boolean, keywordsMode?: boolean }} input
 */
export function collectVoiceEvidence(input) {
  const topic = input.topic
  // 12-07 Wave0 双重过滤修复：LLM 指派集（explicitRecordIds 形态）已被上游语义层
  // 筛过，此处禁再跑词汇规则二次否决（防缺陷触发规则 §28——先例：人话标题分词含
  // 否定词，记录原话必不含 → matched=0 → 空素材「成功」报告，部署端实证）。
  // 关键词形态（规则卡/新建专题）默认保持匹配——开关只在指派集形态由调用方开启。
  // Wave3 ②：keywordsMode 走全量版 keywords 匹配（聚题学出的检索词扫全量，
  // OR 语义 + 产品域硬约束），与指派集/关键词分层形态三态互斥。
  const keywordsMode = Boolean(input.keywordsMode && Array.isArray(topic?.keywords) && topic.keywords.length)
  const matched = input.skipTopicMatch
    ? (input.records || [])
    : keywordsMode
      ? (input.records || []).filter((record) => recordMatchesKeywords(record, topic))
      : (input.records || []).filter((record) => recordMatchesTopic(record, topic))

  const bySource = {}
  const quotes = []
  let expectationCount = 0
  let quoteTotal = 0
  let negativeCount = 0
  const customers = new Set()
  const months = new Map()

  for (const record of matched) {
    const sourceType = recordSourceType(record)
    const row = bySource[sourceType] || (bySource[sourceType] = { count: 0, negative: 0 })
    row.count += 1
    if (isNegativeRecord(record)) { row.negative += 1; negativeCount += 1 }
    const identity = extractCustomerIdentity(record)
    const ck = customerIdentityKey(identity)
    if (ck) customers.add(ck)
    const month = recordMonthKey(record)
    if (month) months.set(month, (months.get(month) || 0) + 1)
    const text = quoteText(record)
    if (text) {
      quoteTotal += 1
      if (EXPECTATION_RE.test(text)) expectationCount += 1
    }
    if (quotes.length < MAX_TOPIC_QUOTES) {
      const quote = quoteFromRecord(record)
      if (quote) quotes.push(quote)
    }
  }

  const parsedMatch = topic.type === 'customer' ? null : parseTopicMatchInput(topic)
  const sourceResonance = {
    rows: Object.entries(bySource).map(([sourceType, row]) => ({
      sourceType,
      count: row.count,
      negative: row.negative,
      negativeRate: row.count ? row.negative / row.count : 0,
    })).sort((a, b) => b.count - a.count),
  }

  const unresolvedSignals = []
  if (matched.length === 0) unresolvedSignals.push('当前周期系统数据中未匹配到相关记录')
  if (matched.length && quoteTotal === 0) unresolvedSignals.push('匹配记录均无客户原话可用（原文缺失）')
  if (matched.length && customers.size === 0) unresolvedSignals.push('记录缺少客户身份信息（疑似上游脱敏）')

  return {
    topic,
    matchedRecordIds: matched.map((record) => String(record.id || '')).filter(Boolean),
    total: matched.length,
    negativeCount,
    negativeRate: matched.length ? negativeCount / matched.length : 0,
    distinctCustomerCount: customers.size,
    monthCounts: Object.fromEntries([...months.entries()].sort(([a], [b]) => a.localeCompare(b))),
    quotes,
    quoteClusters: quoteClusters(matched).slice(0, 5),
    sourceResonance,
    expectation: { count: expectationCount, total: quoteTotal, rate: quoteTotal ? expectationCount / quoteTotal : 0 },
    unresolvedSignals,
    matchNote: input.skipTopicMatch
      ? `样本由 AI 聚题指派 ${matched.length} 条（不按关键词重过滤）`
      : keywordsMode
        ? `关键词匹配（全量版检索词：${(topic.keywords || []).slice(0, 8).join('、')}）`
        : topic.type === 'customer'
          ? `按客户身份匹配（${customers.size ? `命中 ${customers.size} 个客户` : '无身份命中'}）`
          : (formatTopicMatchLayers(parsedMatch?.layers)
            ? `分层匹配（层内或、层间且）：${formatTopicMatchLayers(parsedMatch.layers)}`
            : '按产品/问题关键词匹配（层内为或，层与层为且；允许拆开、中间夹字）'),
    /** 口径②消费示例：根因线索走 normalize 层（③章深读的降级素材） */
    rootCauseLeads: collectRootCauseLeads(matched),
    /** ⑤面板维度分布（problem/journey/requestScene/product——口径②后 problem 无 journeyL1 冒充） */
    dimensions: collectDimensions(matched),
  }
}

/** 维度分布（⑤面板）：problem 走 V2 问题键，journey/scene/product 如实分布 */
function collectDimensions(records) {
  const distribution = (keyOf) => {
    const counts = new Map()
    for (const record of records || []) {
      const key = compactTextV2(keyOf(record))
      if (key) counts.set(key, (counts.get(key) || 0) + 1)
    }
    return [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
  }
  return {
    problem: distribution(recordProblemKey),
    journeyL1: distribution((record) => record.journeyL1),
    journeyL2: distribution((record) => record.journeyL2),
    requestScene: distribution((record) => record.requestScene),
    product: distribution((record) => String(record.product || record.productName || '')),
  }
}

/** 根因线索（③章 LLM 不可用时的「线索直列」素材）——占位剥离一步到位 */
function collectRootCauseLeads(records) {
  const counts = new Map()
  for (const record of records || []) {
    for (const raw of [record.rootCauseReview, record.rootCause]) {
      const text = normalizeRootCauseText(raw)
      if (!text) continue
      counts.set(text, (counts.get(text) || 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(a.name, 'zh-CN'))
    .slice(0, 5)
}

export { customerMatchNote }
