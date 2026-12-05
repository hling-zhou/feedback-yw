import {
  META_KEY_TOPIC_ANALYSIS_RECOMMEND_CACHE,
  TOPIC_RECOMMEND_CACHE_VERSION,
} from './constants.js'
import { compactRecommendCardsForCache } from './recommendTopics.js'

/**
 * 自动失效只跟算法版本 + 推荐窗截止月（自然换月）。导入/改工单不废缓存。
 * @param {{ toMonth?: string, version?: number }} input
 */
export function buildRecommendCacheKey(input = {}) {
  const version = input.version ?? TOPIC_RECOMMEND_CACHE_VERSION
  const toMonth = String(input.toMonth || '')
  return `${version}:${toMonth}`
}

/**
 * @param {{ key?: string, cards?: object[] } | null | undefined} stored
 * @param {string} key
 */
export function recommendCacheMatches(stored, key) {
  return Boolean(
    stored
    && stored.key === key
    && Array.isArray(stored.cards)
    && stored.cards.length > 0,
  )
}

/**
 * @param {{ getMeta?: (k: string) => Promise<unknown> }} adapter
 */
export async function loadRecommendCache(adapter) {
  if (typeof adapter?.getMeta !== 'function') return null
  const raw = await adapter.getMeta(META_KEY_TOPIC_ANALYSIS_RECOMMEND_CACHE)
  if (raw && typeof raw === 'object' && Array.isArray(raw.cards)) return raw
  return null
}

/**
 * @param {{ putMeta?: (k: string, v: unknown) => Promise<void> }} adapter
 * @param {{
 *   key: string,
 *   recordsRevision?: number,
 *   toMonth?: string,
 *   llmPolished?: boolean,
 *   cards: object[],
 *   killedByLlm?: { id: string, title: string, reason: string }[],
 * }} payload
 */
export async function saveRecommendCache(adapter, payload) {
  if (typeof adapter?.putMeta !== 'function') return
  await adapter.putMeta(META_KEY_TOPIC_ANALYSIS_RECOMMEND_CACHE, {
    version: TOPIC_RECOMMEND_CACHE_VERSION,
    key: payload.key,
    recordsRevision: Number(payload.recordsRevision) || 0,
    toMonth: payload.toMonth || '',
    llmPolished: Boolean(payload.llmPolished),
    cards: compactRecommendCardsForCache(payload.cards || []),
    // 阶段 D：LLM 杀死专题的审计明细（人工复核通道），与 cards 同缓存持久化
    killedByLlm: Array.isArray(payload.killedByLlm) ? payload.killedByLlm : [],
    savedAt: new Date().toISOString(),
  })
}
