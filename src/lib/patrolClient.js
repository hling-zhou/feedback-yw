import { apiFetch } from './apiClient.js'

/**
 * API 巡检前端 client（12-15 批次 E · 需求5：举措详情抽屉来源失败组反查）。
 * 服务端真源：server/routes/patrolQuery.js GET /api/patrol/failures/groups/by-action/:actionId。
 * 形态同构 postUseActionClient（apiFetch 包装，无缓存——抽屉打开时拉一次，非 cell 级高频消费）。
 */

/**
 * 按举措 ID 反查关联的巡检失败组（多失败组指同一举措是正常形态；无关联返回空数组）。
 * 行字段（服务端 SELECT 别名同源）：id/groupDate/productKey/productName/poolName/apiPath/
 * metricName/userName/firstRequestId/firstRequestTime/preCompressCount/customerType/
 * rootCauseL1/rootCauseL2（含 manual 双列）/productActionStatus/assignee/
 * establishedAction/actionSchedule。
 * @param {string} actionId
 * @returns {Promise<{ rows: Array<Record<string, unknown>> }>}
 */
export function listFailureGroupsByActionId(actionId) {
  const id = String(actionId ?? '').trim()
  if (!id) return Promise.resolve({ rows: [] })
  return apiFetch(`/api/patrol/failures/groups/by-action/${encodeURIComponent(id)}`)
}
