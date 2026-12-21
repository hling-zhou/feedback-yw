/**
 * 用后即评固定原因清单（PRD §3.10 / task9 控制台 + 投诉回访）
 */
import { normalizeEvidenceText } from './evidence.js'
import { analyzeSentiment, hasNegativeTerm } from '../sentiment.js'

/** 控制台评分类（18 项，含「其他」） */
export const CONSOLE_REASON_TAXONOMY = [
  '功能有缺失',
  '任务操作流程不够简单快捷',
  '缺乏操作指引',
  '不满足业务部署要求',
  '内容/帮助说明不易懂',
  '稳定性不足故障频发',
  '页面打开慢',
  '界面布局不合理',
  '帮助文档说明不清晰',
  '服务不好用/操作过于复杂',
  '找不到需要的产品/功能',
  '存在网络安全问题或风险',
  '自助解决支撑不足',
  '内容/帮助说明不充分',
  '产品价格没有优势',
  '购买时参数/配置选择错误',
  '服务故障频发/无法修复',
  '其他',
]

/** 投诉回访类（6 项，含「其他」） */
export const CALLBACK_REASON_TAXONOMY = [
  '未解决',
  '处理周期长',
  '业务规则',
  '产品质量',
  '服务人员的业务能力',
  '其他',
]

/** 柱状图展示排除标签 */
export const REASON_TAXONOMY_EXCLUDE = new Set(['其他', '业务使用完毕', '空白'])

/** 反馈原因占位词：不算实质负面，也不进入高频低分原因 / 客户原话 */
export const FEEDBACK_REASON_PLACEHOLDERS = new Set([
  '无', '无/不涉及', '/', '业务使用完毕', '业务使用完毕无后续使用需求', '其他',
  // 2026-11-04 用户拍板补充（业务使用完毕口语变体 + 空态/到期表达，整词精确匹配）
  '不使用了', '不用了', '否', '暂无', '不再使用', '使用到期',
])

/**
 * 整条反馈原因等于这些词时不算负面反馈（仅 isSubstantiveFeedbackReason 使用）。
 * 两类词：
 * - 明显正面（满意/很好/不错…）；
 * - 不算对产品不满的原因（2026-12-21 用户拍板）：「购买时参数/配置选择错误」是客户自己的选择问题，
 *   「不满足业务部署要求」是业务不适用——它们不触发「负面反馈」标记，但仍进高频原因统计。
 * 注意：不要加进 FEEDBACK_REASON_PLACEHOLDERS，那个集合还会把它们从高频原因/客户原话里剔掉。
 */
const POSITIVE_FEEDBACK_REASONS = new Set([
  '满意', '非常满意', '很满意', '挺满意', '比较满意',
  '感谢', '好评', '很好', '挺好', '不错', '赞', '可以', '还行',
  '好用', '很好用',
  // 2026-11-04 排查发现库内高频正面单字/叠词（sentiment 判 neutral_inquiry 会误判为负面）
  '好', '非常好',
  // 2026-12-21 用户拍板：不算负反馈的原因（非正面词，见上方说明）
  '购买时参数/配置选择错误', '不满足业务部署要求',
])

/**
 * 否定式正面词守卫：「不(太|很|甚|较)?满意/感谢/好用/好/赞/推荐/流畅/优秀」
 * 这类文本 sentiment 会因正面词命中而误判为 positive，实际是负面，直接按实质负面处理。
 * 「不错」不在其中——它是正面词，由 POSITIVE_FEEDBACK_REASONS / sentiment 正常剔除。
 */
const NEGATED_POSITIVE_RE = /不[太很甚较]?(满意|感谢|好用|好|赞|推荐|流畅|优秀)/

/**
 * 裸动作词：整条反馈恰为该词时是业务动作诉求而非不满，不算实质负面
 * （2026-10-19 用户规则：「如果只有 退订 二字，也不算负面反馈」）。
 * 仅整词精确排除；「退订失败」「无法退订」「想退订共享带宽」等带上下文的仍按实质反馈处理。
 */
const BARE_ACTION_WORDS = new Set(['退订'])

const FIXED_REASON_LABELS = new Set(
  [...CONSOLE_REASON_TAXONOMY, ...CALLBACK_REASON_TAXONOMY].filter((label) => label !== '其他'),
)

/** @param {unknown} value */
export function isValidCustomerText(value) {
  const text = normalizeEvidenceText(value)
  if (!text) return false
  if (FEEDBACK_REASON_PLACEHOLDERS.has(text)) return false
  if (text.toLowerCase() === 'nan') return false
  if (/^\d+$/.test(text)) return false
  if (/^[a-zA-Z]+$/.test(text)) return false
  return true
}

/** @param {unknown} value */
export function isSubstantiveFeedbackReason(value) {
  const text = normalizeEvidenceText(value)
  if (!isValidCustomerText(text)) return false
  if (POSITIVE_FEEDBACK_REASONS.has(text)) return false
  // 裸动作词（整条恰为「退订」等）：业务诉求不算负面，但仍是有效客户文本（保留在原话登记）。
  if (BARE_ACTION_WORDS.has(text)) return false
  // 否定式正面词（如「不太满意」）按负面处理，不交给 sentiment（避免被误判为 positive）
  if (NEGATED_POSITIVE_RE.test(text)) return true
  // 句中含明确负面/异常词：直接按负面处理，不交给 sentiment（2026-12-21）。
  // sentiment 判 positive 只看「含满意/感谢」或正面词计数，不看后面有没有「但是」——
  // 「满意，但是无法退订」会被它判成 positive。反馈原因判定以「有没有不满」为准。
  if (hasNegativeWord(text)) return true
  // 句中含正面词 + 不含任何负面词（2026-12-21 用户拍板，位置不限）：
  // sentiment 判 positive 要求含「满意/感谢」或正面词 ≥2，单个「很好」加中性补充句会被判成
  // neutral_inquiry → 落到下方兜底算负面（部署环境「很好，已完成使用」被标记为负面反馈）。
  // 这里是反馈原因判定，不是工单情感分析：只要表达了正面态度、且句中没有不满，就不算负面。
  // 裸「好」「可以」不收进句中匹配——会打进「好像」「正好」「不好用」（「不好」类由上方否定守卫拦）。
  if (containsPositiveWord(text)) return false
  // 长句正面兜底：sentiment 判为正面则不算负面反馈。
  if (analyzeSentiment(text) === 'positive') return false
  return true
}

/**
 * 句中任意位置的正面词。收明确的态度词，不收裸「好」「可以」（见 isSubstantiveFeedbackReason 说明）。
 */
const POSITIVE_WORD_RE = /很好|非常好|挺好|不错|好用|满意|赞|好评|感谢|还行/

/**
 * 用后即评反馈原因里常见、但 sentiment 负面词表没收全的现象词（sentiment 只收「太卡/很卡/卡死」
 * 等带程度的说法，裸「慢」「卡」在反馈原因里几乎都是不满）。与 hasNegativeTerm 取并集。
 */
const REASON_NEGATIVE_RE = /慢|卡|无法|不能|失败|故障|断网|掉线|中断|缺失|错误|出错|延迟|不稳定|异常/

/** @param {string} text */
function containsPositiveWord(text) {
  return POSITIVE_WORD_RE.test(text)
}

/** @param {string} text */
function hasNegativeWord(text) {
  return hasNegativeTerm(text) || REASON_NEGATIVE_RE.test(text)
}

/**
 * 一格多选项（分号）拆成单条后再判定。
 * @param {unknown} value
 * @returns {string[]}
 */
export function splitFeedbackReasonPieces(value) {
  return String(value ?? '')
    .split(/[;；]/)
    .map((part) => normalizeEvidenceText(part))
    .filter(Boolean)
}

/**
 * @param {unknown} value
 * @returns {'option' | 'quote' | null}
 */
export function classifyCustomerTextKind(value) {
  const text = normalizeEvidenceText(value)
  if (!isValidCustomerText(text)) return null
  if (FIXED_REASON_LABELS.has(text)) return 'option'
  return 'quote'
}

/**
 * @param {string | null | undefined} text
 * @param {string | null | undefined} channel console | callback | sms | …
 * @returns {{ reasonKey: string; label: string } | null}
 */
export function matchReasonTaxonomy(text, channel) {
  return matchAllReasonTaxonomy(text, channel)[0] || null
}

/** Multi-label matching. Evidence may express several needs in one answer. */
export function matchAllReasonTaxonomy(text, channel) {
  const corpus = String(text ?? '')
  if (!corpus) return []
  const ch = String(channel ?? '').trim().toLowerCase()
  const list = ch === 'callback' ? CALLBACK_REASON_TAXONOMY : CONSOLE_REASON_TAXONOMY
  return list
    .filter((label) => label !== '其他' && corpus.includes(label))
    .map((label) => ({ reasonKey: label, label }))
}
