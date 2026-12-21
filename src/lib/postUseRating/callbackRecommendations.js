import {
  isPostUseRatingLibraryRecord,
  isPostUseRatingRecord,
} from '../../domain/postUseRatingImport.js'
import { getEffectiveRootCauseReview } from '../../domain/rootCauseReview.js'
import { POST_USE_RATING_PRODUCT_NAMES } from '../productCatalog/postUseRatingProducts.js'
import { FEEDBACK_REASON_PLACEHOLDERS, isSubstantiveFeedbackReason, isValidCustomerText, splitFeedbackReasonPieces } from './reasonTaxonomy.js'
import { normalizeTicketId } from '../desensitize.js'
import { buildTicketRecordIndex } from '../followUpSatisfactionImport.js'
import { mergeWebSurveyRecords } from './feedbackMerger.js'
import { normalizePostUseKeyCustomers } from '../storage.js'
import { getDisplayCustomerRequest } from '../ticketAnalysis/ticketAnalysisSources.js'

function normalizeText(value) {
  return String(value || '').trim()
}

function normalizeCustomerKey(record) {
  const code = normalizeText(record.customerCode)
  if (code) return `code:${code}`
  return `name:${normalizeText(record.customerName) || '匿名客户'}`
}

function feedbackTime(record) {
  return String(record.createdAt || record.importedAt || '')
}

function normalizeChannel(record) {
  const raw = normalizeText(record.channel || record.sourceSubType)
  if (raw === 'console' || raw === 'web_survey') return 'console'
  if (raw === 'option' || raw === 'web_option') return 'option'
  if (raw === 'callback' || raw === 'satisfaction_callback') return 'callback'
  if (raw === 'sms' || raw === 'sms_survey') return 'sms'
  return raw
}

const CHANNEL_DISPLAY_NAMES = {
  console: '官网评分类',
  option: '选项类',
  sms: '短信渠道',
  callback: '投诉回访',
}

const CHANNEL_DISPLAY_ORDER = ['官网评分类', '选项类', '短信渠道', '投诉回访']

function sortChannelLabels(labels) {
  const set = labels instanceof Set ? labels : new Set(labels || [])
  return CHANNEL_DISPLAY_ORDER.filter((name) => set.has(name)).concat(
    [...set].filter((name) => !CHANNEL_DISPLAY_ORDER.includes(name)),
  )
}

function getEffectiveQuote(record) {
  return (
    normalizeText(record.commentText) ||
    normalizeText(record.customerQuote) ||
    (normalizeText(record.rawText) !== normalizeText(record.lowScoreReason)
      ? normalizeText(record.rawText)
      : '')
  )
}

function getEffectiveReason(record) {
  return normalizeText(record.lowScoreReason)
}

function getSurveyName(record) {
  return (
    normalizeText(record.surveyName) ||
    normalizeText(record.sourceColumns?.['问卷名'])
  )
}

function getTouchpointPageName(record) {
  return (
    normalizeText(record.touchpointPageName) ||
    normalizeText(record.sourceColumns?.['触点页面名称'])
  )
}

function pickLatestSurveyRecord(records) {
  let latest = null
  for (const record of records || []) {
    const channel = normalizeChannel(record)
    if (channel !== 'console' && channel !== 'option') continue
    if (!latest || feedbackTime(record) >= feedbackTime(latest)) latest = record
  }
  return latest
}

/**
 * 11-23 需求一（原话精准分域）：opts.forDisplay=true 时按「列位语义」过滤——
 * ① 剔除与 commentText 完全相等的片段（导入链末位自由文本列在 feedbackReasonTexts 里的重复存储，
 *    真库实证 74dd874d：槽3=commentText 复读——它属于【原话】域不属于「反馈原因」域）；
 * ② 剔除占位词整值（无/不涉及 等——FEEDBACK_REASON_PLACEHOLDERS 单源）。
 * 判负等场景（recordHasNegativeFeedback）不传 forDisplay，全量候选语义不变。
 * @param {object} [opts]
 * @param {boolean} [opts.forDisplay]
 */
export function getFeedbackReasonValues(record, opts = {}) {
  const explicit = Array.isArray(record.feedbackReasonTexts)
    ? record.feedbackReasonTexts
    : []
  const fallback = explicit.length
    ? explicit
    : [
      record.feedbackReasonPrimary,
      record.feedbackReasonSecondary,
      record.feedbackReasonTertiary,
    ]
  const seen = new Set()
  const values = []
  const commentText = opts.forDisplay ? normalizeText(record.commentText) : ''
  for (const candidate of fallback) {
    const text = normalizeText(candidate)
    if (!text || seen.has(text)) continue
    if (opts.forDisplay && text === commentText) continue
    if (opts.forDisplay && FEEDBACK_REASON_PLACEHOLDERS.has(text)) continue
    seen.add(text)
    values.push(text)
  }
  if (!values.length) {
    const comment = normalizeText(record.commentText)
    if (comment) values.push(comment)
  }
  return values
}

/**
 * 2026-11-04 修复：先按分号拆片再逐片判定。
 * 背景：导入解析的三个「客户回答」列原样保留分号多选（如 `其他;业务使用完毕无后续使用需求`），
 * 整串不在占位词集合里 → 逃过精确匹配 → sentiment 兜底把「后续」误判为待跟进 ≠ positive → 整串
 * 被当成实质负面。拆片后每片独立判定：纯占位组合不再判负，混有真负面片的串仍判负（不误伤）。
 * 先例：观察模块 scanTargets.js 已用「拆片 + 逐片判定」的正确姿势，本修复对齐之。
 */
export function recordHasNegativeFeedback(record) {
  return getFeedbackReasonValues(record).some((text) =>
    splitFeedbackReasonPieces(text).some((piece) => isSubstantiveFeedbackReason(piece)))
}

function isLowScoreRecord(record) {
  const score = Number(record.ratingScore)
  return Number.isFinite(score) && score < 7
}

export function isKeyCustomerName(customerName, keyCustomers = []) {
  const name = normalizeText(customerName)
  if (!name) return false
  return normalizePostUseKeyCustomers(keyCustomers).some((keyword) => keyword.includes(name) || name.includes(keyword))
}

export const EMPTY_SURVEY_NAME_LABEL = '未填写问卷名'

function surveyNameForBreakdown(record) {
  // 2026-12-19 设计 D5：短信记录的分布键标为「短信·问卷场景」；问卷场景为空或占位词时标为「短信」
  if (normalizeChannel(record) === 'sms') {
    const scene = normalizeText(record.scene)
    const label = scene && !FEEDBACK_REASON_PLACEHOLDERS.has(scene) ? `短信·${scene}` : '短信渠道'
    return label
  }
  return getSurveyName(record) || EMPTY_SURVEY_NAME_LABEL
}

function scoreBreakdownKey(record, score) {
  return `${surveyNameForBreakdown(record)}\u0000${score}`
}

function buildScoreBreakdownText(map) {
  return [...map.entries()]
    .map(([key, count]) => {
      const sep = key.lastIndexOf('\u0000')
      const surveyName = sep >= 0 ? key.slice(0, sep) : EMPTY_SURVEY_NAME_LABEL
      const score = sep >= 0 ? Number(key.slice(sep + 1)) : Number(key)
      return { surveyName, score, count }
    })
    .sort(
      (a, b) =>
        a.surveyName.localeCompare(b.surveyName, 'zh') || Number(b.score) - Number(a.score),
    )
    .map((item) => `${item.surveyName}*${item.score}分*${item.count}次`)
    .join('；')
}

/**
 * 2026-11-06 方案B（用户拍板）：问卷类清单条目键加月份段——「已纳入/勾选/归档」按月独立，
 * 修复跨月串扰（8 月归档的产品部回溯不再让 9 月同客户同产品行自动显示已纳入）。
 * 月份段 = 组内达标月份集合排序后用 | join（兼容 6a 不拆行拍板：多月并集仍一行，键含全部达标月）。
 * 投诉回访 callbackNonTenItemKey 用工单号天然唯一，不加月份。
 * @param {object} item 建议条目（group；字段动态，局部放宽访问）
 */
export function questionnaireCallbackItemKey(item) {
  /** @type {{ customerCode?: unknown; customerName?: unknown; productName?: unknown; importMonths?: unknown }} */
  const typed = item
  const code = normalizeText(typed?.customerCode)
  const name = normalizeText(typed?.customerName) || '匿名客户'
  const product = normalizeText(typed?.productName)
  // 2026-11-06 实测踩坑：调用链两处传 group——主构建链在 line 384 调用时 importMonths
  // 仍是 Set（数组化在 return 对象 line 389 才发生），此前只认 Array 导致月份段永远为空、
  // 方案B 在线上从未生效。此处同时兼容 Set / Array 两种形态。
  const rawMonths = Array.isArray(typed?.importMonths)
    ? typed.importMonths
    : /** @type {Set<unknown>} */ (typed?.importMonths) instanceof Set
      ? [.../** @type {Set<unknown>} */ (typed.importMonths)]
      : []
  const months = rawMonths
    .map((month) => normalizeText(month).slice(0, 7))
    .filter(Boolean)
    .sort()
  const monthPart = months.length ? `:${months.join('|')}` : ''
  return `q:${code || name}:${product}${monthPart}`
}

/**
 * 短信条目键（2026-12-20 设计 D7 修订）：短信与官网在清单中是两类独立条目，前缀 s: 区分。
 * 客户、产品、月份段与 questionnaireCallbackItemKey 同形态——发送/存档合并时只需把
 * 前缀 s: 换成 q: 即得到合并后记录的身份（见 callbackFollowupTables.mergeFollowupEntries）。
 * @param {object} item 短信条目（字段同官网条目）
 */
export function smsCallbackItemKey(item) {
  return `s:${questionnaireCallbackItemKey(item).slice(2)}`
}

/**
 * 短信条目键 → 合并记录身份键（q: 前缀）。非 s: 键原样返回。
 * @param {string} itemKey
 */
export function toMergedFollowupKey(itemKey) {
  const key = String(itemKey || '')
  return key.startsWith('s:') ? `q:${key.slice(2)}` : key
}

export function callbackNonTenItemKey(item) {
  const ticketId = normalizeText(item?.originalTicketId) || normalizeText(item?.id)
  return `c:${ticketId}`
}

function compareDesc(a, b) {
  return String(b || '').localeCompare(String(a || ''))
}

function summarizeRepeatedValues(values) {
  const counts = new Map()
  const order = []
  for (const value of values || []) {
    const text = normalizeText(value)
    if (!text) continue
    if (!counts.has(text)) order.push(text)
    counts.set(text, (counts.get(text) || 0) + 1)
  }
  return order.map((text) => `${text}（${counts.get(text) || 0}）`).join('；')
}

function resolveProductNames(productNames) {
  const names = Array.isArray(productNames) && productNames.length
    ? productNames
    : [...POST_USE_RATING_PRODUCT_NAMES]
  return new Set(names.map((name) => normalizeText(name)).filter(Boolean))
}

function buildTriggerType(isKeyCustomer, isHighFrequency, isNegativeFeedback) {
  const tags = []
  if (isKeyCustomer) tags.push('重点客户')
  if (isHighFrequency) tags.push('高频低分客户')
  if (isNegativeFeedback) tags.push('负面反馈')
  return tags.join('；')
}

function buildRecommendedReason(group, lowScoreLt7Count, scoreBreakdown, feedbackReasonSummary) {
  const parts = []
  if (lowScoreLt7Count) {
    parts.push(
      `${group.customerName} 在${group.productName}下有 ${lowScoreLt7Count} 次7分以下反馈${scoreBreakdown ? `（${scoreBreakdown}）` : ''}`,
    )
  }
  if (group.isNegativeFeedback) {
    const negativeBit = feedbackReasonSummary
      ? `反馈原因含负面表述（${feedbackReasonSummary}）`
      : '反馈原因含负面表述'
    if (parts.length) parts.push(negativeBit)
    else parts.push(`${group.customerName} 在${group.productName}下有${negativeBit}`)
  }
  const reasons = []
  if (group.isKeyCustomer) reasons.push('命中重点客户名单')
  if (group.isHighFrequency) reasons.push('同一客户单月低分记录达到2次及以上')
  const suffix = reasons.length ? `，${reasons.join('，')}` : ''
  const head = parts.length
    ? parts.join('，')
    : `${group.customerName} 在${group.productName}下建议省代表回访`
  return `${head}${suffix}，建议省代表回访。`
}

function isCallbackTriggerChannel(record) {
  const channel = normalizeChannel(record)
  // 2026-12-20 设计 D7 修订：短信进入清单，但与官网分成两类独立条目（分组键带渠道段，见下方 groups）
  return channel === 'console' || channel === 'option' || channel === 'sms'
}

/**
 * 短信记录的归属主体是否有效（2026-12-20 拍板）：客户名称或产品名称为空、或为占位词
 * （无/不涉及 等）时不入选——没有可回访的客户或产品。判据单源 reasonTaxonomy.isValidCustomerText。
 * 仅用于短信记录；官网记录保持原口径（匿名客户允许进入清单）。
 * @param {object} record
 */
function hasValidSmsSubject(record) {
  return isValidCustomerText(record?.customerName) && isValidCustomerText(record?.productName || record?.product)
}

/**
 * 建议回访清单（官网评分类 / 选项类 / 短信渠道 + 云网产品）。
 * 入选规则（2026-12-19 设计 D34）：反馈原因含实质负面表述，或低于 7 分——二者满足其一即入选。
 * 重点客户、高频低分（同一客户单月低分 ≥2 次）不再决定入选，只作为「建议触发类型」的标记。
 * 官网行与选项行先按 D32 合并成一条反馈，再做入选判定与低分计数（一次反馈只判定、计数一次）。
 * 清单按「渠道 × 客户 × 产品 × 月份」分行（D27）。
 * @param {import('../types.js').FeedbackRecord[]} records
 * @param {string[]} keyCustomers
 * @param {{ productNames?: string[] }} [opts]
 */
export function buildPostUseCallbackRecommendations(records, keyCustomers = [], opts = {}) {
  const keywords = normalizePostUseKeyCustomers(keyCustomers)
  const productNames = resolveProductNames(opts.productNames)
  const channelScoped = mergeWebSurveyRecords(
    (records || [])
      .filter((record) => isPostUseRatingLibraryRecord(record))
      .filter((record) => isCallbackTriggerChannel(record))
      .filter((record) => productNames.has(normalizeText(record.productName || record.product)))
      // 2026-12-20 拍板：短信记录客户/产品为空或占位词时不入选（不进入低分计数，也不进入清单）
      .filter((record) => normalizeChannel(record) !== 'sms' || hasValidSmsSubject(record)),
  )
  const scoped = channelScoped.filter(
    (record) => isLowScoreRecord(record) || recordHasNegativeFeedback(record),
  )

  /**
   * 低分计数按「客户 × 自然月」分别累计，跨产品合并（key = customerCountKey\u0000importMonth），
   * 跨渠道合计（官网 + 短信，2026-12-20 设计 D7）；计数对象是 D32 合并后的反馈，一次反馈只计一次。
   * 该计数自 2026-12-19 设计 D34 起不再决定入选，只用于「高频低分客户」标记（同一客户单月 ≥2 次）。
   */
  /** @type {Map<string, number>} */
  const customerLowScoreCounts = new Map()
  for (const record of channelScoped) {
    if (!isLowScoreRecord(record)) continue
    const customerKey = normalizeText(record.customerName) || normalizeText(record.customerCode)
    if (!customerKey) continue
    const month = normalizeText(record.importMonth)
    const countKey = `${customerKey}\u0000${month}`
    customerLowScoreCounts.set(countKey, (customerLowScoreCounts.get(countKey) || 0) + 1)
  }

  const groups = new Map()
  for (const record of scoped) {
    const customerName = normalizeText(record.customerName) || '匿名客户'
    const customerCode = normalizeText(record.customerCode)
    const productName = normalizeText(record.productName || record.product)
    if (!productName) continue
    const customerCountKey = customerName !== '匿名客户' ? customerName : customerCode
    const isKeyCustomer = keywords.length ? isKeyCustomerName(record.customerName, keywords) : false
    // 逐记录按「其所在月」的计数判定高频（跨产品合并到客户月计数）；阈值沿用 ≥2
    const monthCountKey = `${customerCountKey}\u0000${normalizeText(record.importMonth)}`
    const isHighFrequency = Number(customerLowScoreCounts.get(monthCountKey) || 0) >= 2
    const hasNegative = recordHasNegativeFeedback(record)
    const isLowScore = isLowScoreRecord(record)
    // 2026-12-19 设计 D34（入选规则简化）：低于 7 分或反馈原因含实质负面表述即入选。
    // 重点客户 / 高频低分不再决定入选，只作为「建议触发类型」的标记（isKeyCustomer / isHighFrequency 照常计算）。
    if (!hasNegative && !isLowScore) continue

    // 2026-12-20 设计 D7 修订：分组键带渠道段——短信与官网同客户同产品同月是两条独立条目
    // 2026-12-19 设计 D27：分组键再带月份段——清单按「客户 × 产品 × 月份」分行，每月一行；
    // 条目键随之恒为单月形式 q:客户:产品:月份（importMonths 恒为单元素）
    const channel = normalizeChannel(record) === 'sms' ? 'sms' : 'console'
    const importMonth = normalizeText(record.importMonth)
    const key = `${channel}\u0000${normalizeCustomerKey(record)}\u0000${productName}\u0000${importMonth}`
    const group = groups.get(key) || {
      key,
      channel,
      customerName,
      customerCode,
      productName,
      importMonths: new Set(),
      evidenceRecordIds: [],
      triggerRecords: [],
      scoreBreakdown: new Map(),
      scenes: new Set(),
      latestFeedbackAt: '',
      isKeyCustomer: false,
      isHighFrequency: false,
      isNegativeFeedback: false,
    }
    const score = Number(record.ratingScore)
    group.importMonths.add(normalizeText(record.importMonth))
    // D32：合并后的反馈带 sourceRecordIds（官网行 + 选项行全部原始 id）；未合并的记录（短信等）只有自身 id
    const sourceRecordIds = 'sourceRecordIds' in record ? record.sourceRecordIds : undefined
    group.evidenceRecordIds.push(...(sourceRecordIds || [String(record.id)]))
    group.triggerRecords.push(record)
    if (channel === 'sms') {
      const scene = normalizeText(record.scene)
      if (scene) group.scenes.add(scene)
    }
    if (isLowScore) {
      const breakdownKey = scoreBreakdownKey(record, score)
      group.scoreBreakdown.set(breakdownKey, (group.scoreBreakdown.get(breakdownKey) || 0) + 1)
    }
    group.isKeyCustomer = group.isKeyCustomer || isKeyCustomer
    group.isHighFrequency = group.isHighFrequency || isHighFrequency
    group.isNegativeFeedback = group.isNegativeFeedback || hasNegative
    if (feedbackTime(record) >= group.latestFeedbackAt) {
      group.latestFeedbackAt = feedbackTime(record)
    }
    groups.set(key, group)
  }

  // 2026-12-19 设计 D28：涉及渠道 / 问卷名改取「该条目的入选记录」，不再按客户 × 产品
  // 从全部原始记录里拉相关记录（旧 relatedByKey 已删除）——未入选的记录不再影响条目展示。
  return [...groups.values()]
    .map((group) => {
      const lowScoreLt7Count = group.triggerRecords.filter(isLowScoreRecord).length
      const scoreBreakdown = buildScoreBreakdownText(group.scoreBreakdown)
      const orderedRecords = [...group.triggerRecords].sort((a, b) =>
        compareDesc(feedbackTime(a), feedbackTime(b)),
      )
      const quotes = orderedRecords.map(getEffectiveQuote).filter(Boolean)
      const reasons = orderedRecords.map(getEffectiveReason).filter(Boolean)
      // 11-23 需求一：展示域 reason 汇总启用列位分域过滤（forDisplay）——
      // 与 commentText 重复的自由文本片段、占位词不再混入「反馈原因」展示段；
      // negativeSummary 的判负过滤不受影响（它自带 isSubstantiveFeedbackReason 判定）。
      // feedbackReasons 原始数组字段（零消费方的数据完整性字段）保持全量不动——
      // 展示链只消费 feedbackReasonSummary，双轨分离不互相污染。
      const feedbackReasonsAll = orderedRecords.flatMap((record) => getFeedbackReasonValues(record))
      const feedbackReasonsDisplay = orderedRecords.flatMap((record) => getFeedbackReasonValues(record, { forDisplay: true }))
      const feedbackReasonSummary = summarizeRepeatedValues(feedbackReasonsDisplay)
      // 2026-11-04 拆双字段：负面文案只用「判负命中」的文本，占位词（无/不涉及 等）不再混入
      // 「反馈原因含负面表述（…）」的括号里；「反馈原因」展示列继续用全量 feedbackReasonSummary。
      const negativeFeedbackSummary = summarizeRepeatedValues(
        feedbackReasonsAll.filter((text) =>
          splitFeedbackReasonPieces(text).some((piece) => isSubstantiveFeedbackReason(piece))),
      )
      const related = group.triggerRecords
      const latestSurveyRecord = pickLatestSurveyRecord(related)
      // 涉及渠道 = 该条目入选记录的渠道集合；D32 合并成对的反馈带 mergedChannels（官网评分类 + 选项类）
      const channelLabels = new Set()
      for (const record of related) {
        for (const channel of record.mergedChannels || [normalizeChannel(record)]) {
          const label = CHANNEL_DISPLAY_NAMES[channel] || ''
          if (label) channelLabels.add(label)
        }
      }
      if (!channelLabels.size) channelLabels.add(group.channel === 'sms' ? '短信渠道' : '官网评分类')
      return {
        // 2026-12-20 设计 D7 修订：短信条目键前缀 s:，官网条目 q:；两类条目字段同构，
        // 各自只含本渠道的记录（triggerRecords / lowScoreLt7Count / scoreBreakdown / 反馈原因等）
        itemKey: group.channel === 'sms' ? smsCallbackItemKey(group) : questionnaireCallbackItemKey(group),
        sourceType: 'questionnaire',
        channel: group.channel,
        customerName: group.customerName,
        customerCode: group.customerCode,
        productName: group.productName,
        importMonths: [...group.importMonths].filter(Boolean).sort(),
        triggerType: buildTriggerType(group.isKeyCustomer, group.isHighFrequency, group.isNegativeFeedback),
        lowScoreLt7Count,
        // 仅短信条目有值：该条目下短信的问卷场景集合（去重排序）
        scenes: [...group.scenes].sort((a, b) => a.localeCompare(b, 'zh')),
        scoreBreakdown,
        quoteCount: quotes.length,
        reasonCount: reasons.length,
        quotes,
        reasons,
        feedbackReasons: feedbackReasonsAll,
        quoteSummary: summarizeRepeatedValues(quotes),
        reasonSummary: summarizeRepeatedValues(reasons),
        feedbackReasonSummary,
        negativeFeedbackSummary,
        latestFeedbackAt: group.latestFeedbackAt,
        latestSurveyName: latestSurveyRecord ? getSurveyName(latestSurveyRecord) : '',
        latestTouchpointPageName: latestSurveyRecord ? getTouchpointPageName(latestSurveyRecord) : '',
        channels: sortChannelLabels(channelLabels),
        recommendedReason: buildRecommendedReason(group, lowScoreLt7Count, scoreBreakdown, negativeFeedbackSummary),
        evidenceRecordIds: [...group.evidenceRecordIds],
        completed: Boolean(group.triggerRecords.some((record) => record.customerVisit)),
        isKeyCustomer: group.isKeyCustomer,
        isHighFrequency: group.isHighFrequency,
        isNegativeFeedback: group.isNegativeFeedback,
      }
    })
    .sort(
      (a, b) =>
        Number(b.evidenceRecordIds.length) - Number(a.evidenceRecordIds.length) ||
        Number(b.lowScoreLt7Count) - Number(a.lowScoreLt7Count) ||
        Number(Boolean(b.isKeyCustomer)) - Number(Boolean(a.isKeyCustomer)) ||
        Number(Boolean(b.isHighFrequency)) - Number(Boolean(a.isHighFrequency)) ||
        Number(Boolean(b.isNegativeFeedback)) - Number(Boolean(a.isNegativeFeedback)) ||
        compareDesc(a.latestFeedbackAt, b.latestFeedbackAt) ||
        a.customerName.localeCompare(b.customerName, 'zh') ||
        a.productName.localeCompare(b.productName, 'zh'),
    )
}

/**
 * 投诉回访非10分登记。
 * @param {import('../types.js').FeedbackRecord[]} records
 * @param {{ productNames?: string[]; ticketRecords?: import('../types.js').FeedbackRecord[] }} [opts]
 */
export function buildPostUseCallbackNonTenRecords(records, opts = {}) {
  const productNames = resolveProductNames(opts.productNames)
  const { byTicketId, byId } = buildTicketRecordIndex(opts.ticketRecords || [])
  return (records || [])
    .filter((record) => isPostUseRatingRecord(record))
    .filter((record) => normalizeChannel(record) === 'callback')
    .filter((record) => productNames.has(normalizeText(record.productName || record.product)))
    .map((record) => {
      const score = Number(record.ratingScore)
      const originalTicketId = normalizeText(record.originalTicketId)
      const ticket = originalTicketId
        ? (byTicketId.get(normalizeTicketId(originalTicketId) || originalTicketId) || byId.get(originalTicketId))
        : null
      const mapped = {
        id: String(record.id || record.originalTicketId || `${record.customerName || ''}-${record.productName || record.product || ''}`),
        productName: normalizeText(record.productName || record.product),
        originalTicketId,
        // 12-19 设计方案 4：回访工单编号（来源列「回访工单编号」）透传到清单条目，投诉回访 tab 新增列展示
        followUpTicketId: normalizeText(record.followUpTicketId),
        score,
        customerName: normalizeText(record.customerName),
        customerCode: normalizeText(record.customerCode),
        loginAccountName: record.sourceColumns?.['登录账号名称'] || record.sourceColumns?.['登陆账号名称'] || '',
        dissatisfactionReason: normalizeText(record.lowScoreReason),
        importMonth: normalizeText(record.importMonth),
        customerRequest: ticket ? getDisplayCustomerRequest(ticket) : '',
        problemCause: ticket ? getEffectiveRootCauseReview(ticket) : '',
      }
      return {
        ...mapped,
        itemKey: callbackNonTenItemKey(mapped),
        sourceType: 'callback_non_ten',
      }
    })
    .filter((record) => Number.isFinite(record.score) && record.score !== 10)
    .sort((a, b) =>
      Number(a.score) - Number(b.score)
      || a.productName.localeCompare(b.productName, 'zh')
      || a.customerName.localeCompare(b.customerName, 'zh'))
}
