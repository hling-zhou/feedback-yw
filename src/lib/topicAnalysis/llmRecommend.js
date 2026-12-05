import {
  getLlmCompletionText,
  isLlmAvailable,
  llmChatCompletion,
  parseLlmMessageContent,
} from '../llmClient.js'
import { MAX_TOPIC_RECOMMENDATIONS } from './constants.js'
import { mergeRecommendCards, topRecommendCards } from './recommendTopics.js'

function compactCandidate(card) {
  return {
    id: card.id,
    type: card.type,
    title: card.title,
    sampleSize: card.sampleSize,
    negative: card.negative,
    monthCounts: card.monthCounts,
    sourceTypes: card.sourceTypeLabels || card.sourceTypes,
    products: (card.products || []).slice(0, 6),
    scenarios: card.scenarioLabels || card.scenarios,
    quotes: (card.evidenceQuotes || []).slice(0, 3).map((quote) => quote.text),
  }
}

/**
 * 将 LLM 输出落到规则候选上：只能引用已有 id，合并后重算统计。
 * 阶段 D（12-05）：① title 改写（候选卡标题是标签直拼病句源，LLM 定题命名）；
 * ② killedIds 死专题杀死（读引语后判「不值得跟进」的卡，带审计理由移出推荐，
 * 数字/样本量不由 LLM 碰——杀否只影响去留，不改统计）。
 * @param {object[]} candidates
 * @param {{ cards?: object[], killedIds?: object[] } | null | undefined} parsed
 * @param {{ max?: number }} [options]
 */
export function applyLlmRecommendResult(candidates, parsed, options = {}) {
  const max = options.max ?? MAX_TOPIC_RECOMMENDATIONS
  const byId = new Map((candidates || []).map((card) => [card.id, card]))
  const used = new Set()

  // 阶段 D：死专题清单——killedIds 元素支持 string 或 {id, reason} 形态
  /** @type {Map<string, string>} id → kill reason */
  const killed = new Map()
  for (const row of parsed?.killedIds || []) {
    const id = typeof row === 'string' ? row.trim() : String(row?.id || '').trim()
    const reason = typeof row === 'string' ? '' : String(row?.reason || '').trim()
    if (id && byId.has(id) && !killed.has(id)) killed.set(id, reason)
  }

  const out = []
  for (const row of parsed?.cards || []) {
    const id = String(row?.id || '').trim()
    if (!id || !byId.has(id) || used.has(id) || killed.has(id)) continue
    const mergeIds = (Array.isArray(row.mergeIds) ? row.mergeIds : [])
      .map((item) => String(item || '').trim())
      .filter((item) => item && item !== id && byId.has(item) && !used.has(item))
    used.add(id)
    mergeIds.forEach((item) => used.add(item))
    const sourceCards = [byId.get(id), ...mergeIds.map((item) => byId.get(item))]
    let card = sourceCards.length > 1 ? mergeRecommendCards(sourceCards) : { ...byId.get(id) }
    if (!card) continue
    const intro = String(row.intro || '').trim()
    const whyNow = String(row.whyNow || '').trim()
    const title = String(row.title || '').trim()
    if (intro) card.intro = intro
    if (whyNow) card.whyNow = whyNow
    // 阶段 D：标题改写（定题命名）——「共性问题 · X」标签直拼 → 人话标题
    if (title && title !== card.title) {
      card.title = title.slice(0, 44)
      card.titlePolishedByLlm = true
    }
    card.llmPolished = true
    out.push(card)
    if (out.length >= max) break
  }
  if (!out.length && !killed.size) return topRecommendCards(candidates, max)
  // 全杀/空选兜底：规则序保底至少 1 张（防 LLM 过度清场——杀死是收缩不是清空）
  if (!out.length) return topRecommendCards(candidates, max)
  return out
}

/**
 * 阶段 D：被杀卡审计附件（不进推荐列表，id+理由落缓存供人工复核）。
 * @param {object[]} candidates
 * @param {{ cards?: object[], killedIds?: object[] } | null | undefined} parsed
 * @returns {{ id: string, title: string, reason: string }[]}
 */
export function killedCardsAudit(candidates, parsed) {
  const byId = new Map((candidates || []).map((card) => [card.id, card]))
  const merged = new Set()
  for (const row of parsed?.cards || []) {
    merged.add(String(row?.id || '').trim())
    for (const mid of Array.isArray(row.mergeIds) ? row.mergeIds : []) merged.add(String(mid || '').trim())
  }
  const audit = []
  for (const row of parsed?.killedIds || []) {
    const id = typeof row === 'string' ? row.trim() : String(row?.id || '').trim()
    const reason = typeof row === 'string' ? '' : String(row?.reason || '').trim()
    const card = byId.get(id)
    if (!card || merged.has(id)) continue
    audit.push({ id, title: card.title || '', reason })
  }
  return audit
}

/**
 * 旧出口（无审计）：委托带审计出口，仅取 cards，签名与返回值保持兼容。
 * @param {object[]} candidates
 * @param {object} [settings]
 * @returns {Promise<object[] | null>}
 */
export async function polishRecommendationsWithLlm(candidates, settings) {
  const result = await polishRecommendationsWithLlmAudit(candidates, settings)
  return result?.cards ?? null
}

/**
 * 阶段 D：polish 主出口带审计——返回 { cards, killedAudit }。
 * killedAudit 供调度器落缓存与 logAudit（人工复核死专题判决）。
 * @param {object[]} candidates
 * @param {object} [settings]
 * @returns {Promise<{ cards: object[] | null, killedAudit: { id: string, title: string, reason: string }[] } | null>}
 */
export async function polishRecommendationsWithLlmAudit(candidates, settings) {
  if (!isLlmAvailable(settings) || !candidates?.length) return null
  const payload = candidates.map(compactCandidate)
  const data = await llmChatCompletion(settings, {
    temperature: 0.2,
    // 11-18 加大：推理型模型 reasoning 与正文共享预算，20 卡上限场景思考量随输入规模上涨
    //（实测 237+143，但输入规模是运营变量），8192 对齐报告/patrol 线大输出场景标定。
    max_tokens: 8192,
    messages: [
      {
        role: 'system',
        content:
          '你是云产品体验分析师。只根据给定候选专题做精选：排序、合并相似项、改写标题与简介、杀死不值得跟进的死专题。判断依据候选卡的引语与统计信号——读引语内容辨真伪：若引语显示反馈多为正常业务操作（如满分退订、无投诉实质的咨询）或样本无行动价值，该卡应入 killedIds。输出 JSON：{"cards":[{"id":"...","title":"不超过24字的人话标题，禁照抄标签拼接","mergeIds":[],"intro":"...","whyNow":"..."}],"killedIds":[{"id":"...","reason":"不超过30字的杀死理由"}]}。id 与 mergeIds 必须来自输入。禁止编造新专题、工单、客户或数字。killedIds 谨慎使用，只杀明显无行动价值的专题。最多 20 张 cards。每条 intro/whyNow 各 1-2 句。',
      },
      {
        role: 'user',
        content: JSON.stringify({ candidates: payload }),
      },
    ],
  })
  const parsed = parseLlmMessageContent(getLlmCompletionText(data))
  if (!parsed || !Array.isArray(parsed.cards) || !parsed.cards.length) return null
  return {
    cards: applyLlmRecommendResult(candidates, parsed),
    killedAudit: killedCardsAudit(candidates, parsed),
  }
}
