import { apiFetch } from './apiClient.js'

/** @typedef {import('./postUseRating/sourceRecordDetails.js').SourceRecordGroup} SourceRecordGroup */

/**
 * 按 id 取存档记录的来源原始记录，按来源分组返回展示字段（2026-12-19 设计 §5.3，批次 E1/E3）。
 * 服务端已按来源分组并合并官网行与选项行；前端只负责展示。
 * @param {string[]} recordIds 存档记录上的 sourceRecordIds；为空时调用方不应请求（直接显示空态）
 * @returns {Promise<{ groups: SourceRecordGroup[] }>}
 */
export function resolvePostUseSourceRecords(recordIds) {
  return apiFetch('/api/post-use-source-records/resolve', {
    method: 'POST',
    body: JSON.stringify({ recordIds }),
  })
}
