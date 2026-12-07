/**
 * V2 ④建议章数据装配（第四步）。
 *
 * 分工铁律（12-05 拍板）：建议的动作部分是规则层可复算的（举措库存对账 /
 * 假说对应验证口径），LLM 只在第三步深读时给标题与理由提供人话润色素材，
 * 不在④章引入新 LLM 产物——④章零 LLM 依赖，不造假。
 *
 * 三类建议（规则层）：
 * 1 先跟进已有举措——同产品有开放举措时优先对账（避免重复立项）；
 * 2 按假说验证——③章假说（含 LLM 排序）每条附验证口径（佐证记录入口）；
 * 3 无可依据素材 → 如实「当前样本不足以给出行动建议」。
 */
import { recordProductName } from '../recommendTopics.js'

/** 开放举措判定：status 单源（domain/actionItem.js ACTION_ITEM_STATUS_LABELS 同族语义） */
function isOpenActionItem(item) {
  const status = String(item?.status || '')
  return status !== 'done' && status !== 'cancelled'
}

/**
 * ④章数据装配。
 * @param {{
 *   topic: any,
 *   cause: any,
 *   actionItems?: any[],
 *   voice?: any,
 * }} input
 */
export function buildRecommendationsData({ topic, cause, actionItems = [], voice }) {
  const topicProducts = new Set([recordProductName(topic)].filter(Boolean))
  // 同产品开放举措（宽匹配：topic 产品名互为子串即算同产品线）
  const openItems = (actionItems || []).filter((item) => {
    if (!isOpenActionItem(item)) return false
    const product = recordProductName(item) || item?.product || ''
    if (!product) return false
    for (const hint of topicProducts) {
      if (product.includes(hint) || hint.includes(product)) return true
    }
    return false
  })

  const items = []

  if (openItems.length) {
    items.push({
      id: 'rec-follow',
      type: 'follow_up',
      title: '先跟进已有举措',
      why: `同产品库存中有 ${openItems.length} 项开放举措。`,
      text: `先跟进「${openItems[0]?.title || openItems[0]?.problemKey || '已有举措'}」，避免重复立项。`,
      sourceIds: [],
    })
  }

  // 12-07 拍板：假说不逐条复读（③章已单源展示 statement）——聚合为一行
  // 「按优先级验证机制假说」，依据入口保留（全部假说佐证并集，锚 id 不复制文本）。
  const hypotheses = cause?.llm?.llmApplied ? cause.llm.hypotheses : (cause?.hypotheses || [])
  const supportedHypotheses = hypotheses.filter((hyp) => hyp?.supportRecordIds?.length)
  if (supportedHypotheses.length) {
    const sourceIds = [...new Set(supportedHypotheses.flatMap((hyp) => hyp.supportRecordIds))]
    items.push({
      id: 'rec-verify-hypotheses',
      type: 'investigate',
      title: '按优先级验证机制假说',
      why: `${supportedHypotheses.length} 条假说待验证，排序与陈述见「为什么发生」章。`,
      text: '从佐证记录入口逐条复核假说是否成立，再决定是否立项。',
      sourceIds: sourceIds.slice(0, 4),
    })
  }

  // 12-07 ④章拍板：LLM 开放建议——开放「提什么」不开放「拿什么当证据」。
  // openRecommendations 已在深读层锚真实记录 id 白名单（≤5 条、去重、AI 标注），
  // 这里只做消费侧兜底：仍过滤无 sourceIds 项，逐条落 AI 建议行，排在规则层建议之后。
  const openRecommendations = cause?.llm?.llmApplied && Array.isArray(cause.llm.openRecommendations)
    ? cause.llm.openRecommendations
    : []
  for (const rec of openRecommendations) {
    const text = String(rec?.text || '').trim()
    const sourceIds = (Array.isArray(rec?.evidenceIds) ? rec.evidenceIds : []).map((id) => String(id || '').trim()).filter(Boolean)
    if (!text || !sourceIds.length) continue
    items.push({
      id: `rec-ai-${items.length}`,
      type: 'ai_recommend',
      title: 'AI 建议',
      why: '',
      text,
      sourceIds,
      isAiSuggested: true,
    })
  }

  if (!items.length) {
    return {
      items: [{
        id: 'rec-insufficient',
        type: 'collect',
        title: '样本不足',
        why: '当前周期没有可依据的假说或同产品举措。',
        text: '建议补充材料或放宽关键词后重算，不基于当前样本给行动建议。',
        sourceIds: [],
      }],
      llmApplied: false,
    }
  }

  return { items, llmApplied: Boolean(cause?.llm?.llmApplied) }
}
