/**
 * LLM 语义聚题层（12-05 拍板：专题推荐重设计 Phase 2）。
 *
 * 设计背景：规则分组键（problemType 运营分类/旅程 L2）与语义主题天然错位——
 * 「性能问题」178 条里的记录诉求天差地别（生产实证：专题名与引语两张皮）。
 * 专题定义权移交 LLM：读代表记录原话按客户实际诉求聚类，产出人话专题。
 *
 * 契约三件套（对齐 llmDeepRead 先例，红绿锁定）：
 * - 数字禁区：payload 只有 id/产品/问题键/原话——没有任何计数，LLM 无从改数字；
 * - id 白名单：recordIds 只能引用输入 id，白名单外剔除；
 * - 规模约束：每题 3-30 条、上限 12 题、同记录只归一题（先出现的题）、掉题丢弃。
 *
 * LLM 未配置 / 调用失败 / 产物全非法 → null（调用方降级规则卡，如实标注不造假）。
 */
import {
  getLlmCompletionText,
  isLlmAvailable,
  llmChatCompletion,
  parseLlmMessageContent,
} from '../llmClient.js'

export const TOPIC_CLUSTER_MAX_TOPICS = 12
export const TOPIC_CLUSTER_MIN_RECORDS = 3
export const TOPIC_CLUSTER_MAX_RECORDS = 30
const TITLE_MAX = 20
const ANGLE_MAX = 60

function clampText(value, max) {
  const next = String(value || '').trim()
  return next ? next.slice(0, max) : ''
}

/**
 * 聚题 payload：代表记录直列——数字禁区（无计数对象）。
 * @param {Array<{ id: string, product: string, problemKey: string, quote: string }>} representatives
 */
export function buildClusterPayload(representatives) {
  return {
    records: (representatives || []).map((row) => ({
      id: String(row.id || ''),
      product: String(row.product || ''),
      problemKey: String(row.problemKey || ''),
      quote: String(row.quote || '').slice(0, 200),
    })),
  }
}

/**
 * 校验落装 LLM 聚题产物。非法逐项丢弃，全部非法 → null。
 * @param {any} parsed
 * @param {Array<{ id: string }>} representatives
 */
export function applyClusterResult(parsed, representatives) {
  const topics = parsed?.topics
  if (!Array.isArray(topics) || !topics.length) return null
  const validIds = new Set((representatives || []).map((row) => String(row.id || '')).filter(Boolean))

  /** @type {{ title: string, angle: string, recordIds: string[] }[]} */
  const out = []
  const used = new Set()
  for (const row of topics) {
    if (out.length >= TOPIC_CLUSTER_MAX_TOPICS) break
    const title = clampText(row?.title, TITLE_MAX)
    if (!title) continue
    const angle = clampText(row?.angle, ANGLE_MAX)
    // 题内去重 + 白名单 + 跨题互斥（LLM 可能同题重复引用同一 id——生产形态实测；
    // 单次遍历：先查后记，防 filter/map 分两次遍历导致去重失效）
    const seenInTopic = new Set()
    const recordIds = []
    for (const raw of Array.isArray(row?.recordIds) ? row.recordIds : []) {
      if (recordIds.length >= TOPIC_CLUSTER_MAX_RECORDS) break
      const id = String(raw || '').trim()
      if (!validIds.has(id) || used.has(id) || seenInTopic.has(id)) continue
      seenInTopic.add(id)
      recordIds.push(id)
    }
    if (recordIds.length < TOPIC_CLUSTER_MIN_RECORDS) continue
    recordIds.forEach((id) => used.add(id))
    out.push({ title, angle, recordIds })
  }
  return out.length ? out : null
}

/**
 * 一次聚题调用；LLM 不可用 / 失败 / 产物全非法 → null。
 * @param {Array<{ id: string, product: string, problemKey: string, quote: string }>} representatives
 * @param {any} [settings]
 * @returns {Promise<Array<{ title: string, angle: string, recordIds: string[] }> | null>}
 */
export async function clusterTopicsWithLlm(representatives, settings) {
  if (!isLlmAvailable(settings) || !representatives?.length) return null
  const data = await llmChatCompletion(settings, {
    temperature: 0.2,
    max_tokens: 8192,
    messages: [
      {
        role: 'system',
        content:
          '你是云产品体验分析师。给定一组客户反馈记录（含原话），按客户实际诉求的语义主题聚类：把「讲同一件事」的记录归为一题，而不是按产品列或运营分类标签分组。每题给一个人话标题（不超过20字，说清什么产品上什么诉求或痛点）和一句话视角（不超过60字，点出这个专题该从什么角度切入）。要求：只依据记录原话聚类；不同题的记录不得重叠；单题至少3条、至多30条；最多12题；没有足够共性就少给几题。输出 JSON：{"topics":[{"title":"...","angle":"...","recordIds":["输入记录的 id"]}]}。recordIds 只能来自输入 id，禁止编造记录、客户或数字。',
      },
      { role: 'user', content: JSON.stringify(buildClusterPayload(representatives)) },
    ],
  })
  const parsed = parseLlmMessageContent(getLlmCompletionText(data))
  return applyClusterResult(parsed, representatives)
}
