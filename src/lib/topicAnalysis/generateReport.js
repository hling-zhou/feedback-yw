import { listActionItems } from '../actionItemClient.js'
import { loadVisitRecords } from '../postUseRating/visitRecords.js'
import { collectTopicEvidence } from './collectEvidence.js'
import { buildTopicBrief } from './buildBrief.js'
import { insightifyTopicBriefWithLlm } from './llmInsight.js'
import { qualifyTopicEvidenceWithLlm } from './llmQualify.js'

/**
 * @param {object} visit
 * @param {{ customFromMonth?: string, customToMonth?: string, startDate?: string, endDate?: string } | null | undefined} period
 */
function visitInTopicPeriod(visit, period) {
  if (!period) return true
  const ym = String(visit.importMonth || visit.visitMonth || '').slice(0, 7)
  if (!/^\d{4}-\d{2}$/.test(ym)) return true
  const from = period.customFromMonth || period.startDate?.slice(0, 7)
  const to = period.customToMonth || period.endDate?.slice(0, 7)
  if (!from || !to) return true
  return ym >= from && ym <= to
}

/**
 * @param {{
 *   adapter?: { getMeta?: Function },
 *   settings?: object,
 *   topic: object,
 *   records?: object[],
 *   period?: object | null,
 *   periodLabel?: string,
 *   supplements?: object[],
 *   scopeExclusions?: { total: number, kept: number, excluded: number },
 * }} input
 */
export async function generateTopicReportBrief(input) {
  const topic = input.topic
  const records = Array.isArray(input.records) ? input.records : []
  const supplements = Array.isArray(input.supplements) ? input.supplements : []
  const periodLabel = input.periodLabel || '近6个月'

  let visits = []
  try {
    visits = input.adapter ? await loadVisitRecords(input.adapter) : []
    visits = visits.filter((visit) => visitInTopicPeriod(visit, input.period))
  } catch {
    visits = []
  }

  let actionItems = []
  try {
    const result = await listActionItems({
      search: topic.product || topic.problemKey || topic.query || topic.customerName || '',
      limit: 30,
    })
    actionItems = result?.items || []
  } catch {
    actionItems = []
  }

  let evidence = collectTopicEvidence({
    topic,
    records,
    visits,
    actionItems,
    periodLabel,
    period: input.period,
  })
  // P0-① 样本口径卡：过滤前后差值挂进 evidence（供 brief.scope 呈现，判据同推荐选题）
  evidence.scopeExclusions = input.scopeExclusions || null
  try {
    evidence = await qualifyTopicEvidenceWithLlm(evidence, input.settings)
  } catch {
    // A semantic qualifier must never block the deterministic report.
  }
  let brief = buildTopicBrief({ evidence, supplements })
  try {
    // P3：一次调用承担全部判断生成（替代旧两次润色，LLM 调用 3→2）。
    // 失败/未配置 LLM 静默回退，brief 保持规则形态页面完整。
    brief = await insightifyTopicBriefWithLlm(brief, /** @type {any} */ (input.settings))
  } catch {
    // keep rule brief
  }
  return brief
}
