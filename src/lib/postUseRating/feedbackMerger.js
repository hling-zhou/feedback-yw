/**
 * 官网行与选项行合并（2026-12-19 设计 D32）。
 *
 * 带问卷名的导入格式会把一次反馈存成两行：官网行（channel `console`，来自「评分类」表）与
 * 选项行（channel `option`，来自「选项类」表）。本模块把同一次反馈的两行合并成一条，
 * 供清单的入选判定、低分计数、条目内容、展开列表与附件明细表共用（合并先于判定，三处同源）。
 *
 * 合并依据（本地全库核实，见设计文档 §九 L）：**同一个月、同一客户、同一产品、同一填答时间**。
 * 字段取值：分数、反馈原因、反馈文字、问卷名、产品、客户取官网行；组内没有官网行时取第一行；
 * 问卷场景成对时为「使用、退订」；sourceRecordIds 保留组内全部原始记录 id。
 */

/**
 * 用后即评导入记录在清单侧实际消费的字段。`FeedbackRecord` 的 typedef 未声明其中大部分
 * （导入管线动态注入），此处显式列出，使合并结果在调用方有精确类型。
 * @typedef {import('../types.js').FeedbackRecord & {
 *   customerName?: string,
 *   customerCode?: string,
 *   channel?: string,
 *   sourceSubType?: string,
 *   ratingScore?: number | string | null,
 *   score?: number | string | null,
 *   scene?: string,
 *   lowScoreReason?: string,
 *   commentText?: string,
 *   sourceColumns?: Record<string, string>,
 *   customerVisit?: unknown,
 *   importedAt?: string,
 * }} PostUseRatingRecord
 */

/**
 * 合并后的反馈记录：在基准记录之上附加合并元信息。
 * @typedef {PostUseRatingRecord & {
 *   sourceRecordIds: string[],
 *   mergedChannels: string[],
 * }} MergedFeedbackRecord
 */

const MERGED_SCENE_WHEN_PAIRED = '使用、退订'

function normalizeText(value) {
  return String(value ?? '').trim()
}

function normalizeChannel(record) {
  const raw = normalizeText(record?.channel || record?.sourceSubType)
  if (raw === 'console' || raw === 'web_survey') return 'console'
  if (raw === 'option' || raw === 'web_option') return 'option'
  return raw
}

function feedbackTime(record) {
  return normalizeText(record?.createdAt || record?.importedAt)
}

/**
 * 合并分组键：月份 + 客户 + 产品 + 填答时间（\u0000 分段，避免值内分隔符串扰）。
 * @param {PostUseRatingRecord} record
 */
function mergeGroupKey(record) {
  const customer = normalizeText(record?.customerCode) || normalizeText(record?.customerName) || '匿名客户'
  const product = normalizeText(record?.productName || record?.product)
  return [normalizeText(record?.importMonth), customer, product, feedbackTime(record)].join('\u0000')
}

/**
 * 合并官网行与选项行。
 *
 * - 只处理渠道为 console / option 的记录；其他渠道（短信、投诉回访等）原样透传，不参与合并。
 * - 组内有官网行时以它为准（多条官网行取第一条），否则取第一行。
 * - 成对（同时含官网行与选项行）时：问卷场景（scene）为「使用、退订」。
 * - 输出保持输入的相对顺序：合并组输出在其首条记录的位置；非官网/选项渠道的记录原样透传。
 * @param {PostUseRatingRecord[]} records
 * @returns {(PostUseRatingRecord | MergedFeedbackRecord)[]} 官网/选项记录每条带 sourceRecordIds（组内全部原始记录 id）；
 *   其他渠道原样透传、不带合并元信息
 */
export function mergeWebSurveyRecords(records) {
  /** @type {Map<string, { records: PostUseRatingRecord[], index: number }>} */
  const groups = new Map()
  for (const [index, record] of (records || []).entries()) {
    const channel = normalizeChannel(record)
    if (channel !== 'console' && channel !== 'option') continue
    const key = mergeGroupKey(record)
    const group = groups.get(key)
    if (group) group.records.push(record)
    else groups.set(key, { records: [record], index })
  }

  /** @type {Map<PostUseRatingRecord, PostUseRatingRecord[]>} 原始记录 → 它所在的合并组（首条记录即组的输出位置） */
  const groupByLead = new Map()
  for (const group of groups.values()) groupByLead.set(group.records[0], group.records)

  /** @type {(PostUseRatingRecord | MergedFeedbackRecord)[]} */
  const merged = []
  const consumed = new Set()
  for (const record of records || []) {
    if (consumed.has(record)) continue
    const members = groupByLead.get(record)
    if (!members) {
      // 非官网/选项渠道：原样透传，不参与合并
      merged.push(record)
      continue
    }
    for (const member of members) consumed.add(member)
    const base = members.find((member) => normalizeChannel(member) === 'console') || members[0]
    const paired = members.some((member) => normalizeChannel(member) === 'console')
      && members.some((member) => normalizeChannel(member) === 'option')
    // 这条反馈包含的全部渠道（去重，按 console → option 排序）；未成对时只有 base 自身的渠道
    const mergedChannels = paired ? ['console', 'option'] : [normalizeChannel(base)]
    merged.push({
      ...base,
      sourceRecordIds: members.map((member) => String(member.id)),
      mergedChannels,
      ...(paired ? { scene: MERGED_SCENE_WHEN_PAIRED } : {}),
    })
  }
  return merged
}
