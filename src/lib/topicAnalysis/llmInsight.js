import {
  getLlmCompletionText,
  isLlmAvailable,
  llmChatCompletion,
  parseLlmMessageContent,
} from '../llmClient.js'
import { allowedEvidenceIdSet } from './buildBrief.js'

/**
 * P3 LLM 判断层（PLAN-专题分析报告优化-实现计划.md）：
 * 一次调用承担全部判断生成（替代旧 polishTopicBriefWithLlm +
 * polishTopicAnalysisWithLlm 两次润色，LLM 调用 3→2：qualify 保留 + insight）。
 *
 * 契约（与 11-18 报告 V2 focus 容器同构）：
 * - 数字、P 级、状态、角色、验证口径不进输入，LLM 无从改起；
 * - 输出文本必须锚 evidenceId 白名单，白名单外引用整句丢弃；
 * - hypothesisOrder 只能重排输入假说 id，不能增删；
 * - clusters 每簇引用 ≥2 条合法原话，非法引用剔除后不足则簇丢弃；
 * - 解析失败 / LLM 不可用 → 返回原 brief（规则形态，页面完整）。
 */

const CONCLUSION_MAX = 60
const NARRATIVE_MAX = 400
const WHY_MAX = 250
const REC_TEXT_MAX = 120

function clampText(value, max, fallback = '') {
  const next = String(value || '').trim()
  if (!next) return fallback
  return next.length <= max ? next : next.slice(0, max)
}

function filterSourceIds(ids, allowed) {
  return (Array.isArray(ids) ? ids : [])
    .map((id) => String(id || '').trim())
    .filter((id) => allowed.has(id))
}

/**
 * 压缩输入：统计信号 + 原话 + 规则假说与建议的 id/文本骨架。
 * 禁止传全文工单（DESIGN §5.1 纪律），数字只作信号呈现不要求复述。
 * @param {any} brief
 */
function buildInsightPayload(brief) {
  const analysis = brief.analysis || {}
  const pack = brief.signalPack || {}
  const why = analysis.whyHappened || {}
  return {
    title: brief.topic?.title,
    type: brief.topic?.type,
    topicIntro: brief.topic?.intro || '',
    whyNow: brief.whyNow,
    ruleConclusion: brief.decision?.qualitative?.text,
    ruleAttribution: brief.decision?.attribution?.text,
    trend: analysis.quantitative?.trend,
    concentrationNote: analysis.quantitative?.concentrationNote,
    // 对比信号（撤章后直取 signalPack 原始数据，12-05）：不再依赖已删的
    // analysis.comparisons 章产物——LLM 只拿句柄级摘要，不碰数字复述。
    comparisons: (() => {
      const cmp = pack.comparisons
      if (!cmp) return []
      const parts = []
      if (cmp.productBaseline?.sampleSize) {
        parts.push(`同产品其他问题近期月均 ${Number(cmp.productBaseline.recentAvg || 0).toFixed(1)} 条（样本 ${cmp.productBaseline.sampleSize}）`)
      }
      if (cmp.monthOverMonth?.length) {
        parts.push(`月环比最近 ${cmp.monthOverMonth.length} 个月明细可用`)
      }
      if (cmp.customerMix?.distinctCustomerCount) {
        parts.push(`涉及 ${cmp.customerMix.distinctCustomerCount} 个不同客户${cmp.customerMix.highValueCount ? `，其中高价值 ${cmp.customerMix.highValueCount} 条` : ''}`)
      }
      if (cmp.sourceResonance?.rows?.length) {
        parts.push(`来源共振 ${cmp.sourceResonance.rows.length} 个渠道`)
      }
      return parts
    })(),
    scenarioLabels: brief.topic?.scenarioLabels || [],
    hypotheses: (why.hypotheses?.items || []).map((item) => ({
      id: item.id,
      statement: item.statement,
      support: item.support,
      counter: item.counter,
    })),
    chain: (why.chain || []).map((step) => ({
      label: step.label,
      text: step.text,
      missing: step.missing,
    })),
    recommendations: (analysis.recommendations || []).map((item) => ({
      id: item.id,
      type: item.type,
      title: item.title,
      why: item.why,
      text: item.text,
    })),
    quotes: (brief.quotes || []).slice(0, 8).map((quote) => ({
      id: quote.id,
      recordId: quote.recordId,
      ticketId: quote.ticketId,
      text: quote.text,
      sourceLabel: quote.sourceLabel,
    })),
    supplementPoints: (brief.supplementItems || []).slice(0, 8).map((item) => item.text),
    visitNotes: (brief.visits || []).slice(0, 4).map((visit) => visit.text),
  }
}

/**
 * 校验并落装 LLM 输出。非法产物逐项丢弃，全部非法则返回 null（整体回退规则）。
 * @param {any} parsed LLM 输出 JSON（{ insight: {... }, evidenceIds: [...] }）
 * @param {any} brief
 * @returns {object | null}
 */
export function applyInsightResult(parsed, brief) {
  /** @type {any} */
  const insight = parsed?.insight
  if (!insight || typeof insight !== 'object') return null
  const allowed = allowedEvidenceIdSet(brief)
  const evidenceIds = filterSourceIds(/** @type {any} */ (parsed).evidenceIds, allowed)
  const conclusion = clampText(insight.conclusion, CONCLUSION_MAX)
  // 结论必须锚证据：无合法引用的判断不落装（防无中生有）
  if (!conclusion || evidenceIds.length === 0) return null

  const analysis = brief.analysis || {}
  const why = analysis.whyHappened || {}

  const validHypothesisIds = new Set((why.hypotheses?.items || []).map((item) => item.id))
  const hypothesisOrder = (Array.isArray(insight.hypothesisOrder) ? insight.hypothesisOrder : [])
    .map((id) => String(id || '').trim())
    .filter((id) => validHypothesisIds.has(id))
  const orderedSeen = new Set(hypothesisOrder)
  // 只重排不增删：未提到的假说按规则序补在尾部
  const fullOrder = [
    ...hypothesisOrder,
    ...(why.hypotheses?.items || []).map((item) => item.id).filter((id) => !orderedSeen.has(id)),
  ]

  const quoteIdSet = new Set()
  for (const quote of brief.quotes || []) {
    for (const id of [quote.id, quote.recordId, quote.ticketId]) {
      if (id) quoteIdSet.add(String(id))
    }
  }
  const usedQuoteIds = new Set()
  const clusters = (Array.isArray(insight.clusters) ? insight.clusters : [])
    .map((cluster) => {
      const label = clampText(cluster?.label, 16)
      const ids = (Array.isArray(cluster?.quoteIds) ? cluster.quoteIds : [])
        .map((id) => String(id || '').trim())
        .filter((id) => quoteIdSet.has(id) && !usedQuoteIds.has(id))
      if (!label || ids.length < 2) return null
      // 仅合格簇占用引用：被丢弃的簇不得抢占后续簇的原话
      ids.forEach((id) => usedQuoteIds.add(id))
      return { label, quoteIds: ids }
    })
    .filter(Boolean)
    .slice(0, 5)

  const recIds = new Set((analysis.recommendations || []).map((item) => item.id))
  const recDetails = {}
  for (const rec of Array.isArray(insight.recommendations) ? insight.recommendations : []) {
    const id = String(rec?.id || '').trim()
    if (!recIds.has(id)) continue
    const text = clampText(rec.text, REC_TEXT_MAX)
    if (text) recDetails[id] = text
  }

  const happenedNarrative = clampText(insight.happenedNarrative, NARRATIVE_MAX)
  const whyHappenedNarrative = clampText(insight.whyHappenedNarrative, WHY_MAX)

  return {
    conclusion,
    evidenceIds,
    happenedNarrative,
    whyHappenedNarrative,
    hypothesisOrder: fullOrder,
    clusters,
    recDetails,
    llmApplied: true,
  }
}

/**
 * 一次调用生成全部判断产物；失败/未配置返回原 brief。
 * @param {any} brief
 * @param {import('../storage.js').AppSettings} [settings]
 */
export async function insightifyTopicBriefWithLlm(brief, settings) {
  if (!isLlmAvailable(settings) || !brief?.analysis) return brief
  const data = await llmChatCompletion(settings, {
    temperature: 0.2,
    // 11-18 实测：推理型模型 reasoning 与正文共享预算，1600 必败，8192 稳定。
    max_tokens: 8192,
    messages: [
      {
        role: 'system',
        content: '你是云产品体验分析师。基于输入信号生成专题判断，禁止发明数字、优先级、状态、角色或验证口径（这些由系统锁定）。一句话结论不超过60字且必须能在输入信号中找到依据。输出 JSON：{"insight":{"conclusion":"一句话结论","happenedNarrative":"发生了什么的叙述，不超过400字","whyHappenedNarrative":"机制叙述，150到250字，必须标明假设","hypothesisOrder":["仅重排输入 hypotheses 的 id"],"clusters":[{"label":"不超过16字","quoteIds":["原话id"]}],"recommendations":[{"id":"与输入相同","text":"不超过120字"}]},"evidenceIds":["输入中的 id/ticketId"]}',
      },
      { role: 'user', content: JSON.stringify(buildInsightPayload(brief)) },
    ],
  })
  /** @type {any} */
  const parsed = parseLlmMessageContent(getLlmCompletionText(data))
  const insight = applyInsightResult(parsed, brief)
  if (!insight) return brief
  return {
    ...brief,
    llmApplied: true,
    analysis: {
      ...brief.analysis,
      insight,
    },
  }
}
