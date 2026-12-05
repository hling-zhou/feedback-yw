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

  // 假说验证建议：③章假说（LLM 排序优先）逐条给验证入口
  const hypotheses = cause?.llm?.llmApplied ? cause.llm.hypotheses : (cause?.hypotheses || [])
  for (const hyp of hypotheses) {
    if (items.length >= 4) break
    if (!hyp?.supportRecordIds?.length) continue
    items.push({
      id: `rec-verify-${hyp.id}`,
      type: 'investigate',
      title: `验证假说：${hyp.key || ''}`.trim(),
      why: hyp.statement || '',
      text: `从佐证记录（${hyp.supportRecordIds.length} 条）入手复核该假说是否成立，再决定是否立项。`,
      sourceIds: hyp.supportRecordIds.slice(0, 4),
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
