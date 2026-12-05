/**
 * V2 LLM 深读层（第三步）——③机制章 + ①卡标题/结论句的一次调用产物。
 *
 * 契约（对齐 11-18 报告 V2 focus 容器 + llmInsight 先例）：
 * - 数字、P 级、状态、角色、验证口径不进 prompt 输入，LLM 无从改起；
 * - title/headline/机制假说文本必须锚引语 id 白名单；
 * - hypothesisOrder 只能重排输入假说 id，不能增删；
 * - 解析失败 / LLM 不可用 → 返回 null（调用方如实标注「LLM 未启用」不造假）。
 */
import {
  getLlmCompletionText,
  isLlmAvailable,
  llmChatCompletion,
  parseLlmMessageContent,
} from '../../llmClient.js'

const TITLE_MAX = 24
const HEADLINE_MAX = 60
const NARRATIVE_MAX = 250

function clampText(value, max) {
  const next = String(value || '').trim()
  return next ? next.slice(0, max) : ''
}

/**
 * 深读 payload：title/headline/机制假说素材——只传规则骨架与引语文本，
 * 数字只以「已算好的文本结论」形态出现（如「占同产品 10.0%」），LLM 只转述。
 * @param {any} report generateTopicReportV2 产物
 */
export function buildDeepReadPayload(report) {
  const voice = report.voice || {}
  const cause = report.cause || {}
  return {
    title: report.conclusion?.title || '',
    priorityLabel: report.conclusion?.priority === 'high' ? '重点关注' : '常规关注',
    shareRatioText: report.conclusion?.metrics?.shareRatioText || '',
    negativeRateText: report.conclusion?.metrics?.negativeRate
      ? `${Math.round(report.conclusion.metrics.negativeRate * 100)}%`
      : '',
    quotes: (voice.quotes || []).slice(0, 8).map((quote) => ({
      id: quote.id,
      recordId: quote.recordId,
      ticketId: quote.ticketId,
      text: quote.text,
      sourceLabel: quote.sourceLabel,
    })),
    ruleHypotheses: (cause.hypotheses || []).map((item) => ({
      id: item.id,
      key: item.key,
      statement: item.statement,
      quoteIds: item.quoteIds,
    })),
    rootCauseLeads: voice.rootCauseLeads || [],
    quoteClusters: (voice.quoteClusters || []).slice(0, 5).map((c) => ({ key: c.key, count: c.count })),
  }
}

/**
 * 校验落装 LLM 深读产物。非法逐项丢弃，全部非法 → null。
 * @param {any} parsed
 * @param {any} report
 */
export function applyDeepReadResult(parsed, report) {
  const deep = parsed?.deep
  if (!deep || typeof deep !== 'object') return null
  const voice = report.voice || {}
  const cause = report.cause || {}

  const quoteIdSet = new Set()
  for (const quote of voice.quotes || []) {
    for (const id of [quote.id, quote.recordId, quote.ticketId]) {
      if (id) quoteIdSet.add(String(id))
    }
  }

  // title：人话命名（≤24 字），禁止空串回写
  const title = clampText(deep.title, TITLE_MAX)
  // headline：一句话结论（≤60 字），必须锚引语
  const headline = clampText(deep.headline, HEADLINE_MAX)
  const evidenceIds = (Array.isArray(deep.evidenceIds) ? deep.evidenceIds : [])
    .map((id) => String(id || '').trim())
    .filter((id) => quoteIdSet.has(id))
  if (!headline || evidenceIds.length === 0) return null

  // 机制假说：只重排输入 id + 改写 statement，不增删
  const validHypIds = new Set((cause.hypotheses || []).map((item) => item.id))
  const hypById = new Map((cause.hypotheses || []).map((item) => [item.id, item]))
  const orderedHypotheses = []
  const seen = new Set()
  for (const row of Array.isArray(deep.hypotheses) ? deep.hypotheses : []) {
    const id = String(row?.id || '').trim()
    if (!validHypIds.has(id) || seen.has(id)) continue
    const base = hypById.get(id)
    const statement = clampText(row.statement, NARRATIVE_MAX)
    orderedHypotheses.push({
      id,
      key: base.key,
      count: base.count,
      supportRecordIds: base.supportRecordIds,
      quoteIds: base.quoteIds,
      sceneCounts: base.sceneCounts,
      journeyCounts: base.journeyCounts,
      statement: statement || base.statement,
      llmPolished: Boolean(statement),
    })
    seen.add(id)
  }
  // 未提到的假说按规则序补在尾部（不丢信息）
  for (const base of cause.hypotheses || []) {
    if (!seen.has(base.id)) orderedHypotheses.push({ ...base, llmPolished: false })
  }

  return {
    title,
    headline,
    evidenceIds,
    hypotheses: orderedHypotheses,
    llmApplied: true,
  }
}

/**
 * 一次深读调用；LLM 不可用 / 失败 / 产物全非法 → null（调用方如实标注）。
 * @param {any} report
 * @param {any} [settings]
 */
export async function deepReadTopicWithLlm(report, settings) {
  if (!isLlmAvailable(settings) || !report) return null
  const data = await llmChatCompletion(settings, {
    temperature: 0.2,
    // 11-18 实测：推理型模型 reasoning 与正文共享预算，8192 稳定
    max_tokens: 8192,
    messages: [
      {
        role: 'system',
        content: '你是云产品体验分析师。基于输入的规则专题报告做三件事：一、给专题起一个人话标题（不超过24字，说清产品与问题）；二、写一句话结论（不超过60字，必须能在输入原话中找到依据）；三、对机制假说按解释力排序并改写陈述（150到250字，必须标明这是假设）。输出 JSON：{"deep":{"title":"...","headline":"...","evidenceIds":["输入原话的 id"],"hypotheses":[{"id":"仅重排输入 id","statement":"..."}]}}。禁止发明数字、工单、客户或新假说。',
      },
      { role: 'user', content: JSON.stringify(buildDeepReadPayload(report)) },
    ],
  })
  const parsed = parseLlmMessageContent(getLlmCompletionText(data))
  return applyDeepReadResult(parsed, report)
}
