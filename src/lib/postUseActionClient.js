import { apiFetch } from './apiClient.js'

/** @param {'trace'|'visit'} ownerType @param {string} ownerId */
function ownerUrl(ownerType, ownerId) {
  return `/api/post-use-actions/${ownerType}/${encodeURIComponent(ownerId)}`
}

/** @param {'trace'|'visit'} ownerType @param {string} ownerId */
export function listPostUseActions(ownerType, ownerId) {
  return apiFetch(ownerUrl(ownerType, ownerId))
}

/**
 * @param {'trace'|'visit'} ownerType
 * @param {string} ownerId
 * @param {{ actionId?: string; newAction?: { content: string; detail?: string; scheduleAt?: string; productKey?: string } }} input
 */
export function addPostUseAction(ownerType, ownerId, input) {
  return apiFetch(ownerUrl(ownerType, ownerId), {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

/** @param {'trace'|'visit'} ownerType @param {string} ownerId @param {string} actionId */
export function removePostUseAction(ownerType, ownerId, actionId) {
  return apiFetch(`${ownerUrl(ownerType, ownerId)}/${encodeURIComponent(actionId)}`, {
    method: 'DELETE',
  })
}

/**
 * actionId 级缓存（12-14 需求2 修正②）：同一举措的「关联反馈」cell 与「影响产品」cell
 * 各自消费本接口，无缓存时同行两 cell = 两次 fetch。缓存键 = actionId，值 = in-flight
 * Promise（并发去重）+ 已落结果；失败 Promise 落缓存后即删，保证重试不被错误缓存钉死。
 */
const postUseActionSourcesCache = new Map()

/** @param {string} actionId */
export function listPostUseActionSources(actionId) {
  const id = String(actionId ?? '').trim()
  if (!id) return Promise.resolve({ traces: [], visits: [] })

  const cached = postUseActionSourcesCache.get(id)
  if (cached) return cached

  const pending = apiFetch(`/api/post-use-actions/linked/${encodeURIComponent(id)}`)
    .then((res) => {
      const settled = Promise.resolve({ traces: res?.traces || [], visits: res?.visits || [] })
      postUseActionSourcesCache.set(id, settled)
      return { traces: res?.traces || [], visits: res?.visits || [] }
    })
    .catch((err) => {
      // 失败不进缓存：下次消费（含导出）可重试；仅清除 in-flight 槽位
      if (postUseActionSourcesCache.get(id) === pending) {
        postUseActionSourcesCache.delete(id)
      }
      throw err
    })
  postUseActionSourcesCache.set(id, pending)
  return pending
}

/** 测试与数据刷新后重建用：清空 actionId 级缓存。 */
export function resetPostUseActionSourcesCache() {
  postUseActionSourcesCache.clear()
}
