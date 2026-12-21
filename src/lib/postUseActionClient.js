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

/**
 * 批量取多个举措的回访/溯源关联（12-21 跨档关联同步）：列表页按当前页举措 ID 一次查完，
 * 单元格直接消费——避免逐行请求。返回 { actionId: { traces, visits } }，未关联的 ID 不出现。
 * 不进 actionId 级缓存（结果集随页变化，由调用方按页持有）。
 * @param {string[]} actionIds
 * @returns {Promise<Record<string, { traces: any[], visits: any[] }>>}
 */
export function listPostUseActionSourcesBatch(actionIds) {
  const ids = [...new Set((actionIds || []).map((id) => String(id ?? '').trim()).filter(Boolean))]
  if (!ids.length) return Promise.resolve({})
  return apiFetch('/api/post-use-actions/linked/batch', {
    method: 'POST',
    body: JSON.stringify({ actionIds: ids }),
  }).then((res) => res?.byActionId || {})
}
