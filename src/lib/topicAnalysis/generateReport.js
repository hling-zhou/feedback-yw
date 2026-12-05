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
/**
 * 阶段 C（12-05）：matched 子集二次拉取 full 语料。
 * 保护三则：① adapter 无 listRecordsByIds 能力（旧本地 IDB 模式）→ 返回空数组，
 * 报告回退 list 投影形态（原链路不破坏）；② matched 超 MAX_EVIDENCE_FULL_RECORDS
 * （5000）→ 放弃二次拉取（防单专题全库灌内存，超大专题本来就该先拆）；
 * ③ 拉取失败 → 静默回退（LLM 语料是增强不是依赖）。
 * @param {{ listRecordsByIds?: (ids: string[], fields?: 'list' | 'full') => Promise<object[]> } | undefined} adapter
 * @param {{ matchedRecordIds?: string[] }} evidence
 * @returns {Promise<object[]>}
 */
const MAX_EVIDENCE_FULL_RECORDS = 5000

async function loadFullRecordsForEvidence(adapter, evidence) {
  if (typeof adapter?.listRecordsByIds !== 'function') return []
  const ids = (evidence?.matchedRecordIds || []).filter(Boolean)
  if (!ids.length || ids.length > MAX_EVIDENCE_FULL_RECORDS) return []
  try {
    const records = await adapter.listRecordsByIds(ids, 'full')
    return Array.isArray(records) ? records : []
  } catch {
    return []
  }
}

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

  /** @type {any} 证据对象在二次拉取/LLM 限定阶段被重建，保持宽类型（既有 381 条 TS2339 同族） */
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

  // 阶段 C（12-05 撤表面统计根因）：matched 子集二次拉 full 语料——首屏加载
  // fields:'list' 裁掉 rawText/handlingText/customerQuote/responseText 原文，
  // LLM 深读（引语选取/诉求聚类/机制叙述）没有原文只能看标签。此处只补
  // 语料不改规则统计（数字仍由规则层锁定），LLM 不可用时原文同样进报告
  // （quotes 兜底从 rawText 取，见 quoteText 的回退链）。
  const fullRecords = await loadFullRecordsForEvidence(input.adapter, evidence)
  if (fullRecords.length) {
    evidence = {
      ...evidence,
      ...collectTopicEvidence({
        topic,
        records: fullRecords,
        visits,
        actionItems,
        periodLabel,
        period: input.period,
      }),
      scopeExclusions: evidence.scopeExclusions,
    }
  }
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
