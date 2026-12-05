import { extractValidCustomerTexts } from '../postUseRating/customerQuotes.js'
import { normalizeChannel } from '../postUseRating/customerQuotes.js'
import { recordMatchesTracedCustomer } from './tracedCustomers.js'
import { recordSourceType } from '../../snapshots/recordScope.js'

/**
 * @param {Record<string, unknown>} record
 */
export function postUseHasNegativeFeedback(record) {
  return extractValidCustomerTexts(record).some((item) => item.polarity === 'negative')
}

/**
 * 推荐专题样本口径（12-04 方向 A + 12-06 拍板①-B 渠道排噪，判据单源）：
 *
 * A. 投诉/咨询工单一律保留；
 * B. tracedIndex **传入对象**（含空索引，服务端推荐链恒传）时启用 12-06 收窄口径：
 *   1. 用后即评「callback 渠道」（投诉回访，人工跟进产物）保留；
 *   2. 其余渠道（console 官网评分 / option 选项 / sms 短信）仅当命中已溯源客户索引
 *      （省代表回访 + 产品部溯源）才保留，未命中 → 剔除（大盘满意度噪音不进推荐）；
 *   3. 保留的记录仍受满分过滤约束（10 分且无负面反馈 → 剔除）。
 * C. tracedIndex **未传**（null/undefined，钻取报告链 generateJob 先例）→ 仅 12-04 旧判据
 *    （满分过滤，全渠道）——专题报告要呈现该客户完整反馈面貌，不随推荐口径收窄。
 *
 * 推荐链「未建索引」的诚实语义由服务端保证：buildRecommendTracedCustomerIndex
 * 恒返回索引对象（数据源读取失败时为空集 → 全部剔除），不会传 undefined 放水。
 *
 * @param {Record<string, unknown>} record
 * @param {import('./tracedCustomers.js').TracedCustomerIndex | null | undefined} [tracedIndex]
 */
export function keepRecordForTopicRecommend(record, tracedIndex) {
  if (recordSourceType(record) !== 'post_use_rating') return true
  // ①-B 渠道排噪（12-06 拍板）：仅推荐链（传入索引对象）启用；
  // 非 callback 的用后即评渠道必须命中溯源索引，否则剔除
  if (tracedIndex && normalizeChannel(record) !== 'callback' && !recordMatchesTracedCustomer(record, tracedIndex)) {
    return false
  }
  // 满分好评过滤（12-04 方向 A，两链共用）
  const score = Number(record?.ratingScore ?? record?.score)
  if (score !== 10) return true
  return postUseHasNegativeFeedback(record)
}

/**
 * @param {Record<string, unknown>[] | null | undefined} records
 * @param {import('./tracedCustomers.js').TracedCustomerIndex | null | undefined} [tracedIndex]
 */
export function filterRecordsForTopicRecommend(records, tracedIndex) {
  return (records || []).filter((row) => keepRecordForTopicRecommend(row, tracedIndex))
}

/**
 * 样本口径统计（12-04 P0-①）：过滤前后差值——报告头「样本口径卡」的数据源。
 * 与 filterRecordsForTopicRecommend 同判据单源（keepRecordForTopicRecommend），
 * 差值 = 被新判据剔除的条数（满分好评 + 非 callback 未溯源渠道）。
 * @param {Record<string, unknown>[] | null | undefined} records
 * @param {import('./tracedCustomers.js').TracedCustomerIndex | null | undefined} [tracedIndex]
 */
export function countTopicRecommendExclusions(records, tracedIndex) {
  const all = records || []
  const total = all.length
  const kept = all.filter((row) => keepRecordForTopicRecommend(row, tracedIndex)).length
  return { total, kept, excluded: total - kept }
}
