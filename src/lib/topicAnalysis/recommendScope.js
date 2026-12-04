import { extractValidCustomerTexts } from '../postUseRating/customerQuotes.js'
import { recordSourceType } from '../../snapshots/recordScope.js'

/**
 * @param {object} record
 */
export function postUseHasNegativeFeedback(record) {
  return extractValidCustomerTexts(record).some((item) => item.polarity === 'negative')
}

/**
 * 推荐专题：丢掉用后即评「10 分且无负面反馈」的记录；投诉/咨询一律保留。
 * @param {object} record
 */
export function keepRecordForTopicRecommend(record) {
  if (recordSourceType(record) !== 'post_use_rating') return true
  const score = Number(record?.ratingScore ?? record?.score)
  if (score !== 10) return true
  return postUseHasNegativeFeedback(record)
}

/**
 * @param {object[] | null | undefined} records
 */
export function filterRecordsForTopicRecommend(records) {
  return (records || []).filter(keepRecordForTopicRecommend)
}

/**
 * 样本口径统计（12-04 P0-①）：过滤前后差值——报告头「样本口径卡」的数据源。
 * 与 filterRecordsForTopicRecommend 同判据单源（keepRecordForTopicRecommend），
 * 差值 = 用后即评中「10 分且无负面反馈」被剔除的条数。
 * @param {object[] | null | undefined} records
 */
export function countTopicRecommendExclusions(records) {
  const all = records || []
  const total = all.length
  const kept = all.filter(keepRecordForTopicRecommend).length
  return { total, kept, excluded: total - kept }
}
