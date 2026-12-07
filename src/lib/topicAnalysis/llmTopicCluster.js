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

export const TOPIC_CLUSTER_MAX_TOPICS = 25
export const TOPIC_CLUSTER_MIN_RECORDS = 3
export const TOPIC_CLUSTER_MAX_RECORDS = 30
const TITLE_MAX = 20
const ANGLE_MAX = 60
/** Wave3 ②：每题关键词上限 8、每词 ≤20 字（全量版匹配词，非展示文案） */
const KEYWORD_MAX_COUNT = 8
const KEYWORD_MAX_LEN = 20
/** Wave3 ② 召回闸门：keywords 对代表记录实测召回 ≥50% 才出全量版（宁缺毋滥） */
export const KEYWORDS_RECALL_THRESHOLD = 0.5

function clampText(value, max) {
  const next = String(value || '').trim()
  return next ? next.slice(0, max) : ''
}

/**
 * 聚题 payload：代表记录直列——数字禁区（无计数对象）。
 * 12-06 截断实证修复：记录以短序号 ref（r1..rN）引用，不透出 36 字符 UUID——
 * 输出契约 12 题 × 30 条 UUID ≈ 14k tokens 必然撑爆 max_tokens 8192
 * （finish_reason=length 实锤），序号化后输出规模 ≈ 1.8k tokens。
 * @param {Array<{ id: string, product: string, problemKey: string, quote: string }>} representatives
 */
export function buildClusterPayload(representatives) {
  return {
    records: (representatives || []).map((row, index) => ({
      ref: `r${index + 1}`,
      product: String(row.product || ''),
      problemKey: String(row.problemKey || ''),
      quote: String(row.quote || '').slice(0, 200),
    })),
  }
}

/**
 * Wave3 ② keywords 形态清洗：字符串数组、去空白、每词截断 ≤20 字、去重、≤8 词。
 * 全非法 → 空数组（字段恒在，消费方形态稳定）。
 * 12-07 A 档拆分：本函数只管形态，题内零命中词剔除（质量清洗）在 applyClusterResult
 * 落装层做——两层职责分离，纯形态层可直测。
 * @param {any} raw
 */
export function cleanKeywords(raw) {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(raw) ? raw : []) {
    if (out.length >= KEYWORD_MAX_COUNT) break
    // 契约是字符串数组——非字符串项（数字/对象/null）属违约，直接剔除
    if (typeof item !== 'string') continue
    const word = item.trim().slice(0, KEYWORD_MAX_LEN)
    if (!word || seen.has(word)) continue
    seen.add(word)
    out.push(word)
  }
  return out
}

/**
 * 12-07 A 档质量清洗：题内零命中词剔除（线上全量版漂移复盘）。
 * 先例：「退订释放与关联计费不透明」全量版漂成「解封与恢复路径」——keywords 混入
 * 题内代表记录原话零命中的泛化词，OR 匹配把场外同词记录（账号封禁/服务恢复）吸进
 * 全量版语料池，二次深读读到变了味的原话，主题整个翻掉。
 * 判据：keyword 必须在题内代表记录原话中至少命中 1 条——零命中 = 无题内语料支撑，
 * 属凭空造词信号（与 strictLabels「只选不造」同判据族）。宁可少词（全量版召回
 * 略降）不可脏词（主题漂移）。
 * @param {string[]} keywords 形态清洗后的词
 * @param {string[]} quotes 题内代表记录原话
 * @returns {string[]} 至少命中 1 条原话的词，保序
 */
function keepInTopicKeywords(keywords, quotes) {
  const pool = (quotes || []).map((q) => String(q || '')).filter(Boolean)
  if (!pool.length) return []
  return (keywords || []).filter((word) => pool.some((quote) => quote.includes(word)))
}

/**
 * Wave3 ② 召回闸门（纯函数）：keywords 对题内代表记录原话实测召回率。
 * 召回 = 题内原话命中任一 keyword 的记录数 / 题内记录数。
 * ≥50% 才 passed——「关键词连自己题的代表都召不回一半，拿去扫全量必然跑偏，
 * 宁缺毋滥，该题只出样本版」（设计文档 §4 拍板）。
 * @param {{ keywords?: string[], recordIds?: string[] }} topic
 * @param {Array<{ id: string, quote: string }>} representatives
 * @returns {{ passed: boolean, recallRatio: number }}
 */
export function keywordsRecallGate(topic, representatives) {
  const keywords = (Array.isArray(topic?.keywords) ? topic.keywords : []).map(String)
  const ids = (Array.isArray(topic?.recordIds) ? topic.recordIds : []).map(String)
  if (!keywords.length || !ids.length) return { passed: false, recallRatio: 0 }
  const quoteById = new Map((representatives || []).map((row) => [String(row?.id || ''), String(row?.quote || '')]))
  let hit = 0
  for (const id of ids) {
    const quote = quoteById.get(id) || ''
    if (keywords.some((word) => quote.includes(word))) hit += 1
  }
  const recallRatio = hit / ids.length
  return { passed: recallRatio >= KEYWORDS_RECALL_THRESHOLD, recallRatio }
}

/**
 * 校验落装 LLM 聚题产物。非法逐项丢弃，全部非法 → null。
 * 12-06 序号化契约：payload 用 rN 短序号，此处映射回真实 id（映射表单源：
 * representatives 下标），白名单外的 ref / 已用 ref / 题内重复 ref 剔除。
 * @param {any} parsed
 * @param {Array<{ id: string, quote?: string }>} representatives
 */
export function applyClusterResult(parsed, representatives) {
  const topics = parsed?.topics
  if (!Array.isArray(topics) || !topics.length) return null
  // ref → 真实 id 映射（单源：输入下标——payload 侧 ref 同公式生成）
  const refToId = new Map()
  ;(representatives || []).forEach((row, index) => {
    const id = String(row?.id || '')
    if (id) refToId.set(`r${index + 1}`, id)
  })
  const validIds = new Set(refToId.values())

  /** @type {{ title: string, angle: string, recordIds: string[], keywords?: string[] }[]} */
  const out = []
  const used = new Set()
  for (const row of topics) {
    if (out.length >= TOPIC_CLUSTER_MAX_TOPICS) break
    const title = clampText(row?.title, TITLE_MAX)
    if (!title) continue
    const angle = clampText(row?.angle, ANGLE_MAX)
    // 题内去重 + 白名单 + 跨题互斥（LLM 可能同题重复引用同一 ref——生产形态实测；
    // 单次遍历：先查后记，防 filter/map 分两次遍历导致去重失效）。
    // 输入形态兼容：旧契约 recordIds 直 id（既有测试）与新契约 ref 均接受。
    const seenInTopic = new Set()
    const recordIds = []
    for (const raw of Array.isArray(row?.recordIds) ? row.recordIds : []) {
      if (recordIds.length >= TOPIC_CLUSTER_MAX_RECORDS) break
      const key = String(raw || '').trim()
      const id = refToId.get(key) || (validIds.has(key) ? key : '')
      if (!id || used.has(id) || seenInTopic.has(id)) continue
      seenInTopic.add(id)
      recordIds.push(id)
    }
    if (recordIds.length < TOPIC_CLUSTER_MIN_RECORDS) continue
    recordIds.forEach((id) => used.add(id))
    // Wave3 ②：keywords 落装（形态清洗），供报告链全量版匹配与召回闸门。
    // 12-07 A 档质量清洗：题内零命中词剔除——泛化词/凭空词是全量版主题漂移的
    // 直接来源（线上先例：退订计费题漂成解封恢复），落装前按题内原话实测过滤。
    const quoteByIdForKeywords = new Map((representatives || []).map((row) => [String(row?.id || ''), String(row?.quote || '')]))
    const inTopicQuotes = recordIds.map((id) => quoteByIdForKeywords.get(id) || '')
    const keywords = keepInTopicKeywords(cleanKeywords(row?.keywords), inTopicQuotes)
    out.push({ title, angle, recordIds, keywords })
  }
  return out.length ? out : null
}

/**
 * 聚题截断审计（12-06 拍板 C 方案：落装可观测——「为什么只有 N 题」从此有数据可答）。
 * 区分「LLM 没出更多题」与「LLM 想出更多题但被上限截断」——旧形态两者产物上不可区分。
 * @param {any} parsed LLM 原始解析产物
 * @param {number} appliedCount 落装后的题数
 * @returns {{ rawTopicCount: number, truncated: boolean } | null}
 */
export function clusterTruncationAudit(parsed, appliedCount) {
  const rawCount = Array.isArray(parsed?.topics) ? parsed.topics.length : 0
  if (!rawCount) return null
  return {
    rawTopicCount: rawCount,
    truncated: rawCount > appliedCount,
  }
}

/**
 * 取 LLM 原始响应的题数（未经校验/截断的 raw topics 长度）。
 * 调度器审计用：与落装题数对比即可判截断（parsed 透出由 clusterTopicsWithLlm 内部完成，
 * 此处独立导出纯函数避免改变其返回契约）。审计路径永不 throw——解析失败记 0（无 raw 数据
 * 时 truncated 恒 false，不误报截断）。
 * @param {any} data llmChatCompletion 响应
 * @returns {number}
 */
export function getClusterRawTopics(data) {
  try {
    // 响应形态对齐 llmClient 解析链（getLlmCompletionText → parseLlmMessageContent）
    const parsed = /** @type {any} */ (parseLlmMessageContent(getLlmCompletionText(data)))
    return Array.isArray(parsed?.topics) ? parsed.topics.length : 0
  } catch {
    return 0
  }
}

/**
 * 一次聚题调用；LLM 不可用 / 失败 / 产物全非法 → null。
 * 12-06 审计扩展：返回形态从 topics 数组改为 { topics, rawData }——rawData 供调度器
 * 量测 raw 题数（截断审计）；既有消费方仅调度器一处已同步。
 * @param {Array<{ id: string, product: string, problemKey: string, quote: string }>} representatives
 * @param {any} [settings]
 * @returns {Promise<{ topics: Array<{ title: string, angle: string, recordIds: string[] }>, rawData: any } | null>}
 */
export async function clusterTopicsWithLlm(representatives, settings) {
  if (!isLlmAvailable(settings) || !representatives?.length) return null
  const data = await llmChatCompletion(settings, {
    temperature: 0.2,
    // 12-06 截断双实证：deepseek 推理型模型 max_tokens 覆盖思考+正文。
    // 实测一：8192 → 思考 ~10k 烧光、content 为空（finish_reason=length）。
    // 实测二：16384 → reasoning_tokens 16384 全烧 + 277ms 完成（≈59k tokens/s 物理上
    // 不可能是真推理）——300 条组合枚举式思考无自然终点的「思考逃逸」形态，加预算
    // 只会让模型思考更久。修法三件：① reasoning_effort minimal 抑制无界思考（网关
    // 实测接受且生效：reasoning_tokens 80）；② 序号化 ref 压缩输出（~2k）；③ 16384
    // 兜底余量（minimal 下实际消耗远低于上限）。
    // 12-06 部署端截断终局实证（fetch 探针量测）：minimal 是「力度提示」非硬预算——
    // 复杂聚题任务模型仍自主思考 13951 tokens（简单任务压到 80），本地成功实为
    // 贴线通过（completion 15054/16384，余量仅 8%）——部署端代表内容复杂度略高
    // 即撞线。32768 = 网关实测接受值（finish stop 全程跑通），思考观测峰值 15k，
    // 上调后余量翻倍；调大不增加消耗（按实际生成计费）。
    reasoning_effort: 'minimal',
    max_tokens: 32768,
    messages: [
      {
        role: 'system',
        content:
          '你是云产品体验分析师。给定一组客户反馈记录（每条有 ref 短序号、产品、问题键与原话），按客户实际诉求的语义主题聚类：把「讲同一件事」的记录归为一题，而不是按产品列或运营分类标签分组。每题给一个人话标题（不超过20字，说清什么产品上什么诉求或痛点）、一句话视角（不超过60字，点出这个专题该从什么角度切入）和一组检索关键词（不超过8个词，从本题记录的原话中提炼能召回同类记录的词，如产品词、故障词、客户会用词——禁止凭空造词）。检索关键词质量要求：每个词必须是本题记录原话中出现过的字面词；禁用「恢复」「失败」「路径」等在任何产品上都高频出现的通用词单独作关键词；产品词必须列在关键词首位。要求：只依据记录原话聚类；不同题的记录不得重叠；单题至少3条、至多30条；最多25题；没有足够共性就少给几题。输出 JSON：{"topics":[{"title":"...","angle":"...","keywords":["..."],"recordIds":["r1","r2"]}]}。recordIds 只能引用输入记录的 ref 短序号（如 r1、r27），keywords 只能用中文或原话中出现过的词汇，禁止编造不存在的序号、记录、客户或数字。',
      },
      { role: 'user', content: JSON.stringify(buildClusterPayload(representatives)) },
    ],
  })
  const parsed = parseLlmMessageContent(getLlmCompletionText(data))
  const topics = applyClusterResult(parsed, representatives)
  if (!topics) return null
  return { topics, rawData: data }
}
