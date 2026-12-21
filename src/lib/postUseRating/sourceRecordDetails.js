/**
 * 回访来源原始反馈明细（2026-12-19 设计 §3.2 方案 2、§3.3 方案 3，批次 E2）。
 *
 * 一条存档记录（溯源 / 回访）带 `sourceRecordIds`，指向它聚合的用后即评原始记录。本模块把这些
 * 原始记录按来源分成三组并投影成展示所需字段：抽屉的展开列表（方案 2）与回访邮件附件的
 * 明细表（方案 3）共用，保证两处看到的行数、合并方式一致。
 *
 * 来源分组（固定顺序，某来源无记录则不出该组，D12）：
 *   questionnaire —— 官网问卷类：渠道 console（官网评分类）/ option（选项类）
 *   callback      —— 投诉回访非10分：渠道 callback
 *   sms           —— 短信渠道：渠道 sms
 *
 * 官网组内先按 C2 的 mergeWebSurveyRecords 合并官网行与选项行（D32）：同一次反馈在导入时存成
 * 两行，这里合并成一行展示，并保留两条原始记录 id。
 */

import { mergeWebSurveyRecords } from './feedbackMerger.js'
import { getFeedbackReasonValues } from './callbackRecommendations.js'

/** @typedef {'questionnaire' | 'callback' | 'sms'} SourceRecordGroupType */

/**
 * 展示用明细行。各来源只用到其中一部分字段，其余为空串。
 * @typedef {Object} SourceRecordDetail
 * @property {string} id 首条原始记录 id（官网合并行为官网行 id）
 * @property {string[]} sourceRecordIds 这一行对应的全部原始记录 id（官网合并行为两条，其余一条）
 * @property {'console' | 'option' | 'callback' | 'sms'} channel 渠道（官网组每行标渠道，D7）
 * @property {string} surveyName 问卷名（官网）
 * @property {string} createdAt 填答时间 / 客户回复时间
 * @property {string[]} feedbackReasons 反馈原因（官网、短信），已按展示口径过滤占位词
 * @property {string} scene 问卷场景（短信；官网合并行不展示）
 * @property {string} sourceProductName 产品规格：原始记录的产品名称，为空时取产品名称（D23）
 * @property {string} followUpTicketId 回访工单编号（投诉回访）
 * @property {string} originalTicketId 原工单编号（投诉回访）
 * @property {string} lowScoreReason 不满原因（投诉回访）
 */

/**
 * @typedef {Object} SourceRecordGroup
 * @property {SourceRecordGroupType} sourceType
 * @property {SourceRecordDetail[]} records
 */

const GROUP_ORDER = /** @type {SourceRecordGroupType[]} */ (['questionnaire', 'callback', 'sms'])

function text(value) {
  return String(value ?? '').trim()
}

/** 渠道归一：兼容历史值 web_survey / web_option / satisfaction_callback / sms_survey */
function normalizeChannel(record) {
  const raw = text(record?.channel || record?.sourceSubType)
  if (raw === 'console' || raw === 'web_survey') return 'console'
  if (raw === 'option' || raw === 'web_option') return 'option'
  if (raw === 'sms' || raw === 'sms_survey') return 'sms'
  if (raw === 'callback' || raw === 'satisfaction_callback') return 'callback'
  return raw
}

/**
 * 来源分组：console / option → 官网问卷类；callback → 投诉回访；sms → 短信。未知渠道不进任何组。
 * @param {Record<string, unknown>} record
 * @returns {SourceRecordGroupType | ''}
 */
function sourceTypeOf(record) {
  const channel = normalizeChannel(record)
  if (channel === 'console' || channel === 'option') return 'questionnaire'
  if (channel === 'callback') return 'callback'
  if (channel === 'sms') return 'sms'
  return ''
}

/**
 * 产品规格（D23）：取原始记录的 sourceProductName（入库时原样保存的「产品名称」列，
 * 弹性公网IP 下的「共享带宽」只在这里保留）；为空时取产品名称。
 * @param {Record<string, unknown>} record
 */
function productSpecOf(record) {
  return text(record?.sourceProductName) || text(record?.productName || record?.product)
}

/**
 * 把一条原始记录投影成展示行。
 * @param {Record<string, unknown> & { sourceRecordIds?: string[], mergedChannels?: string[] }} record
 *   原始记录，或 mergeWebSurveyRecords 的合并结果
 * @returns {SourceRecordDetail}
 */
function toDetail(record) {
  const ids = Array.isArray(record.sourceRecordIds) && record.sourceRecordIds.length
    ? record.sourceRecordIds.map((id) => text(id)).filter(Boolean)
    : [text(record.id)].filter(Boolean)
  const mergedChannels = Array.isArray(record.mergedChannels) ? record.mergedChannels : []
  const channel = mergedChannels.length
    ? /** @type {'console' | 'option'} */ (mergedChannels[0])
    : normalizeChannel(record)
  return {
    id: ids[0] || '',
    sourceRecordIds: ids,
    channel: /** @type {'console' | 'option' | 'callback' | 'sms'} */ (channel || ''),
    surveyName: text(record.surveyName),
    createdAt: text(record.createdAt),
    feedbackReasons: getFeedbackReasonValues(record, { forDisplay: true }),
    scene: text(record.scene),
    sourceProductName: productSpecOf(record),
    followUpTicketId: text(record.followUpTicketId),
    originalTicketId: text(record.originalTicketId),
    lowScoreReason: text(record.lowScoreReason),
  }
}

const EMPTY_GROUPS = /** @type {SourceRecordGroup[]} */ ([])

/**
 * 按来源分组展示行（纯函数）。
 *
 * - 只输出 `recordIds` 里出现、且能在 `records` 中找到的记录；id 不存在则不出现。
 * - `recordIds` 为空时直接返回空数组，不做任何计算。
 * - 官网组先经 mergeWebSurveyRecords 合并成对反馈（D32），组内保持输入顺序。
 * - 某来源无记录则不出该组（D12）。
 *
 * @param {readonly string[]} recordIds 存档记录上的来源记录 id
 * @param {ReadonlyArray<Record<string, unknown>>} records 按 id 取到的原始记录（可含不在 recordIds 内的记录，会被忽略）
 * @returns {SourceRecordGroup[]}
 */
export function buildSourceRecordGroups(recordIds, records) {
  const wanted = new Set((recordIds || []).map((id) => text(id)).filter(Boolean))
  if (!wanted.size) return EMPTY_GROUPS
  const byId = new Map()
  for (const record of records || []) {
    const id = text(record?.id)
    if (id && wanted.has(id) && !byId.has(id)) byId.set(id, record)
  }
  if (!byId.size) return EMPTY_GROUPS

  /** @type {Record<SourceRecordGroupType, Record<string, unknown>[]>} */
  const buckets = { questionnaire: [], callback: [], sms: [] }
  for (const id of wanted) {
    const record = byId.get(id)
    if (!record) continue
    const type = sourceTypeOf(record)
    if (type) buckets[type].push(record)
  }

  /** @type {SourceRecordGroup[]} */
  const groups = []
  for (const type of GROUP_ORDER) {
    const bucket = buckets[type]
    if (!bucket.length) continue
    const rows = type === 'questionnaire'
      ? mergeWebSurveyRecords(/** @type {any[]} */ (bucket))
      : bucket
    const details = rows.map((row) => toDetail(row))
    if (details.length) groups.push({ sourceType: type, records: details })
  }
  return groups
}

export { GROUP_ORDER as SOURCE_RECORD_GROUP_ORDER }

/** 来源标签文案（与 PostUseFeedbackText 的 sourceLabel 入参配套，批次 E4） */
export const SOURCE_LABELS = /** @type {const} */ ({
  questionnaire: '官网评分类',
  callback: '投诉回访非10分',
  sms: '短信渠道',
})

/** 来源记录分组 → 标签（与 SOURCE_LABELS 同文案） */
const GROUP_LABEL_BY_TYPE = /** @type {Record<SourceRecordGroupType, string>} */ ({
  questionnaire: SOURCE_LABELS.questionnaire,
  callback: SOURCE_LABELS.callback,
  sms: SOURCE_LABELS.sms,
})

/** scoreSource（旧导入列）→ 渠道，与 customerVisitImport.SCORE_SOURCE_TO_CHANNEL 同口径 */
const SCORE_SOURCE_CHANNEL = /** @type {Record<string, 'console' | 'sms' | 'callback'>} */ ({
  控制台评分: 'console',
  短信评分: 'sms',
  投诉回访: 'callback',
})

/**
 * 溯源抽屉的来源标签：读 item.sourceType（'questionnaire' | 'callback_non_ten' | 其他）。
 * 与清单侧 callbackRecommendations 的 sourceType 取值对齐。
 * @param {{ sourceType?: unknown }} item
 * @returns {string}
 */
export function resolveJiraSourceLabel(item) {
  const type = text(item?.sourceType)
  if (type === 'questionnaire') return SOURCE_LABELS.questionnaire
  if (type === 'callback_non_ten') return SOURCE_LABELS.callback
  // 12-20 口径修订 H：短信条目独立后 sourceType 为 'sms'
  if (type === 'sms') return SOURCE_LABELS.sms
  return ''
}

/**
 * 回访抽屉的来源标签（设计 E4）：
 *   ① 优先按来源记录分组取：分组只有一组时取该组；多组时按「官网 > 投诉回访 > 短信」取首组；
 *   ② 没有分组（未请求 / 存量）但 originalTicketId 非空 → 投诉回访非10分；
 *   ③ 否则回退读 scoreSource（旧导入列；批次 F 会删除该逻辑）。
 * @param {{ originalTicketId?: unknown, scoreSource?: unknown }} record 回访记录
 * @param {SourceRecordGroup[] | undefined} [groups] buildSourceRecordGroups 的产物；未加载时传 undefined
 * @returns {string}
 */
export function resolveVisitSourceLabel(record, groups) {
  if (groups && groups.length) return GROUP_LABEL_BY_TYPE[groups[0].sourceType] || ''
  if (text(record?.originalTicketId)) return SOURCE_LABELS.callback
  const channel = SCORE_SOURCE_CHANNEL[text(record?.scoreSource)]
  if (channel === 'console') return SOURCE_LABELS.questionnaire
  if (channel === 'sms') return SOURCE_LABELS.sms
  if (channel === 'callback') return SOURCE_LABELS.callback
  return ''
}
