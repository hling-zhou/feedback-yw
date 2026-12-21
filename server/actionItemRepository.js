import { getDb } from './db.js'
import { bumpDataRevision } from './dataRevision.js'
import {
  aggregateActionItemsByProductStatus as aggregateActionItemsByProductStatusDomain,
  isActionItemStatus,
  unlinkTicketFromActionItem,
  recomputeActionItemLinkedDataSources,
  createEmptyActionItemStatusCounts,
} from '../src/domain/actionItem.js'
import { buildProductNameByKeyMap } from '../src/lib/productCatalog.js'
import {
  actionItemHasLinkedTicketInPeriod,
  buildTicketIdSetFromRecords,
} from '../src/domain/actionItemPeriodFilter.js'
import {
  applyActionItemWriteMetadata,
  getActionItemRevision,
  ACTION_ITEM_CONFLICT_CODE,
} from '../src/domain/actionItemRevision.js'
import { applyActionItemWarningLevel } from '../src/domain/actionItemWarning.js'
import {
  enrichActionItemWithRequirementProgress,
  hasRequirementTicketLinks,
} from '../src/domain/requirementTicketProgress.js'
import { requirementTicketProgressRepository } from './requirementTicketProgressRepository.js'
import { storageRepository } from './storageRepository.js'
import { observationRepository } from './observationRepository.js'
import { postUseJiraRepository } from './postUseJiraRepository.js'
import { META_KEY_POST_USE_VISITS } from '../src/lib/postUseRating/visitRecords.js'
import { normalizePostUseActionIds } from '../src/domain/postUseActions.js'
import {
  actionItemMatchesJourneyL1Filter,
  actionItemMatchesProblemTypeFilter,
} from '../src/domain/actionItemDisplay.js'
import { buildProblemCentricView } from '../src/domain/actionProblemScope.js'

/**
 * @typedef {import('../src/domain/actionItem.js').ActionItem} ActionItem
 * @typedef {import('../src/domain/actionItem.js').ActionItemStatus} ActionItemStatus
 */

/**
 * @typedef {Object} ActionItemListQuery
 * @property {string} [productKey]
 * @property {string} [productKeys] - 逗号分隔多选
 * @property {ActionItemStatus} [status]
 * @property {string} [statuses] - 逗号分隔多选
 * @property {'ticket' | 'post_use' | 'observation' | 'api_patrol'} [source] - 举措来源过滤（单值，兼容旧调用）
 * @property {('ticket' | 'post_use' | 'observation' | 'api_patrol')[]} [sources] - 举措来源过滤（多值合并视图，优先于 source）
 * @property {string} [ticketId] - 关联工单号
 * @property {string} [impactedProductName] - 影响产品（12-15 需求6：关联反馈实际覆盖的产品名；集合包含语义，与列展示同字面）
 * @property {string} [linkedDataSources] - 逗号分隔多选
 * @property {string} [problemType] - 问题类型（快照/首单回退）
 * @property {string} [journeyL1] - 用户旅程一级（快照/首单回退）
 * @property {string} [painPoint] - 问题模糊搜索（painPointSnapshot 子串匹配，12-14 需求4）
 * @property {string} [firstProposedFrom] - YYYY-MM-DD
 * @property {string} [firstProposedTo] - YYYY-MM-DD
 * @property {string} [insightPeriodId] - 仅保留关联到该周期内工单的举措
 * @property {string} [search] - content 模糊匹配
 * @property {number} [limit]
 * @property {number} [offset]
 */

/**
 * @typedef {Object} ActionItemListResult
 * @property {ActionItem[]} items
 * @property {number} total
 * @property {number} limit
 * @property {number} offset
 */

function parseJson(text) {
  return JSON.parse(text)
}

function stringifyJson(value) {
  return JSON.stringify(value)
}

/**
 * @param {ActionItem} item
 */
function actionItemIndexFields(item) {
  return {
    productKey: item.productKey?.trim() || '',
    productName: item.productName?.trim() || '',
    status: item.status,
    source: item.source === 'post_use' || item.source === 'observation' || item.source === 'api_patrol' ? item.source : 'ticket',
    firstProposedAt: item.firstProposedAt?.trim() || '',
    scheduleAt: item.scheduleAt?.trim() || '',
    warningLevel: item.warningLevel || 'none',
  }
}

/**
 * @param {ActionItemListQuery} query
 * @param {ActionItem[]} items
 */
/**
 * @param {string} insightPeriodId
 * @returns {Set<string>}
 */
function getTicketIdsForInsightPeriod(insightPeriodId) {
  const id = insightPeriodId?.trim()
  if (!id) return new Set()
  const { records } = storageRepository.listRecords({ insightPeriodId: id })
  return buildTicketIdSetFromRecords(records)
}

/**
 * @param {ActionItem[]} items
 * @returns {Map<string, import('../src/domain/actionItemDisplay.js').ActionItemFeedbackLookup>}
 */
function buildFeedbackLookupForActionItems(items) {
  /** @type {Set<string>} */
  const neededIds = new Set()
  for (const item of items) {
    const firstId = item.linkedTicketIds?.[0]?.trim()
    if (firstId) neededIds.add(firstId)
  }
  if (!neededIds.size) return new Map()

  const { records } = storageRepository.listRecords({})
  /** @type {Map<string, import('../src/domain/actionItemDisplay.js').ActionItemFeedbackLookup>} */
  const map = new Map()
  for (const record of records) {
    const ticketId = record.ticketId?.trim()
    if (!ticketId || !neededIds.has(ticketId) || map.has(ticketId)) continue
    map.set(ticketId, {
      problemType: record.problemType,
      journeyL1: record.journeyL1,
      journeyL2: record.journeyL2,
    })
  }
  return map
}

/**
 * 影响产品名集合 lookup（12-15 需求6）：按档位口径为举措构建「举措 → 产品名 Set」。
 * - ticket/observation 档：全部 linkedTicketIds → 工单 product || productName（全集，与列同口径）
 *   + 回访/溯源关联的产品名（12-21 跨档关联同步：回访/溯源可选全部档举措，其关联须计入）；
 * - post_use 档：溯源 traces + 回访 visits 一次预聚合（防 N 举措 N 次调用）；
 * - api_patrol 档：恒空集（设计内——巡检举措关联的是失败组，无影响产品）。
 * @param {ActionItem[]} items
 * @returns {Map<string, Set<string>>}
 */
function buildImpactedProductNamesForActionItems(items) {
  /** @type {Map<string, Set<string>>} */
  const map = new Map()
  if (!items.length) return map

  // 12-21 口径统一：各非巡检档均并入工单产品（用后即评档也可被投诉工单关联）
  const needsTicketLookup = items.some((item) => item.source !== 'api_patrol')
  // 12-21 跨档关联同步：回访/溯源可关联任意档举措，非巡检档均须预聚合回访/溯源产品名
  const needsPostUseLookup = items.some((item) => item.source !== 'api_patrol')

  /** 工单号 → 产品名（11-07 双读：payload product 优先，导入原始列回退） */
  let productNameByTicketId = null
  if (needsTicketLookup) {
    const { records } = storageRepository.listRecords({})
    productNameByTicketId = new Map()
    for (const record of records) {
      const ticketId = record.ticketId?.trim()
      if (!ticketId || productNameByTicketId.has(ticketId)) continue
      const name = String(record?.product ?? record?.productName ?? '').trim()
      if (name) productNameByTicketId.set(ticketId, name)
    }
  }

  /** 举措 → 溯源/回访产品名集合（一次全量预聚合） */
  let postUseNamesByActionId = null
  if (needsPostUseLookup) {
    postUseNamesByActionId = new Map()
    const { traces, visits } = listPostUseActionSourcesAll()
    for (const entry of [...traces, ...visits]) {
      const ids = normalizePostUseActionIds(entry?.actionIds, entry?.actionId)
      const name = String(entry?.product ?? entry?.productName ?? '').trim()
      if (!name || !ids.length) continue
      for (const id of ids) {
        if (!postUseNamesByActionId.has(id)) postUseNamesByActionId.set(id, new Set())
        postUseNamesByActionId.get(id).add(name)
      }
    }
  }

  for (const item of items) {
    const set = new Set()
    if (item.source !== 'api_patrol') {
      // 12-21 跨档关联同步 + 口径统一：各非巡检档举措一律 = 工单产品 + 回访/溯源关联的产品名
      //（用后即评档被投诉工单关联后同样并入工单产品）
      for (const name of postUseNamesByActionId?.get(item.id) || []) set.add(name)
      for (const ticketId of item.linkedTicketIds || []) {
        const name = productNameByTicketId?.get(String(ticketId).trim())
        if (name) set.add(name)
      }
    }
    if (set.size) map.set(item.id, set)
  }
  return map
}

/**
 * post_use 全量溯源/回访行（listPostUseActionSources 的全量形态，服务端进程内消费）。
 * @returns {{ traces: Array<Record<string, unknown>>, visits: Array<Record<string, unknown>> }}
 */
function listPostUseActionSourcesAll() {
  const traces = postUseJiraRepository.list({ limit: 0 }).items
  const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
  const visits = Array.isArray(raw?.records) ? raw.records : []
  return { traces, visits }
}

function filterActionItemsInMemory(query, items) {
  let filtered = items

  if (query.insightPeriodId?.trim()) {
    const ticketIdsInPeriod = getTicketIdsForInsightPeriod(query.insightPeriodId)
    filtered = filtered.filter((item) =>
      actionItemHasLinkedTicketInPeriod(item, ticketIdsInPeriod),
    )
  }

  if (query.ticketId?.trim()) {
    const tid = query.ticketId.trim()
    filtered = filtered.filter((item) => (item.linkedTicketIds || []).includes(tid))
  }

  const selectedSources = (query.linkedDataSources?.split(',') ?? [])
    .map((s) => s.trim())
    .filter(Boolean)
  if (selectedSources.length) {
    const sourceSet = new Set(selectedSources)
    filtered = filtered.filter((item) =>
      (item.linkedDataSources || []).some((s) => sourceSet.has(s)),
    )
  }

  if (query.search?.trim()) {
    const needle = query.search.trim().toLowerCase()
    filtered = filtered.filter((item) => item.content.toLowerCase().includes(needle))
  }

  const needFeedbackLookup = Boolean(query.problemType?.trim() || query.journeyL1?.trim())
  const feedbackByTicketId = needFeedbackLookup
    ? buildFeedbackLookupForActionItems(filtered)
    : undefined

  if (query.problemType?.trim()) {
    const problemType = query.problemType.trim()
    filtered = filtered.filter((item) =>
      actionItemMatchesProblemTypeFilter(item, problemType, feedbackByTicketId),
    )
  }

  if (query.painPoint?.trim()) {
    const painPointNeedle = query.painPoint.trim().toLowerCase()
    filtered = filtered.filter((item) =>
      String(item.painPointSnapshot || '').toLowerCase().includes(painPointNeedle),
    )
  }

  // 影响产品（12-15 需求6）：举措影响产品名集合包含所选名字 → 命中。
  // 口径与 ImpactedProductsCell/导出同源（ticket 全集工单双读名 / post_use 溯源回访 / 巡检空集）。
  if (query.impactedProductName?.trim()) {
    const impactedName = query.impactedProductName.trim()
    const namesByActionId = buildImpactedProductNamesForActionItems(filtered)
    filtered = filtered.filter((item) => namesByActionId.get(item.id)?.has(impactedName) || false)
  }

  if (query.journeyL1?.trim()) {
    const journeyL1 = query.journeyL1.trim()
    filtered = filtered.filter((item) =>
      actionItemMatchesJourneyL1Filter(item, journeyL1, feedbackByTicketId),
    )
  }

  return filtered
}

/**
 * @param {ActionItemListQuery} [query]
 * @returns {{ uniqueProductKeys: string[]; uniqueStatuses: ActionItemStatus[]; items: ActionItem[] }}
 */
function getFilteredActionItems(query = {}) {
  const db = getDb()

  /** @type {string[]} */
  const clauses = []
  /** @type {unknown[]} */
  const params = []

  const productKeys = [
    ...(query.productKey?.trim() ? [query.productKey.trim()] : []),
    ...(query.productKeys?.split(',').map((k) => k.trim()).filter(Boolean) || []),
  ]
  const uniqueProductKeys = [...new Set(productKeys)]
  if (uniqueProductKeys.length === 1) {
    clauses.push('product_key = ?')
    params.push(uniqueProductKeys[0])
  }

  const statuses = [
    ...(query.status && isActionItemStatus(query.status) ? [query.status] : []),
    ...(query.statuses?.split(',').map((s) => s.trim()).filter(isActionItemStatus) || []),
  ]
  const uniqueStatuses = [...new Set(statuses)]
  if (uniqueStatuses.length === 1) {
    clauses.push('status = ?')
    params.push(uniqueStatuses[0])
  }
  if (query.firstProposedFrom?.trim()) {
    clauses.push('first_proposed_at >= ?')
    params.push(query.firstProposedFrom.trim())
  }
  if (query.firstProposedTo?.trim()) {
    clauses.push('first_proposed_at <= ?')
    params.push(query.firstProposedTo.trim())
  }
  if (query.sources?.length) {
    // 多值来源过滤（如 投诉/咨询档 = ticket+observation 合并视图）
    const valid = query.sources.filter((v) => v === 'ticket' || v === 'post_use' || v === 'observation' || v === 'api_patrol')
    if (valid.length) {
      clauses.push(`source IN (${valid.map(() => '?').join(',')})`)
      params.push(...valid)
    }
  } else if (query.source === 'ticket' || query.source === 'post_use' || query.source === 'observation' || query.source === 'api_patrol') {
    clauses.push('source = ?')
    params.push(query.source)
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = db
    .prepare(
      `SELECT payload FROM action_items ${where} ORDER BY first_proposed_at DESC, id DESC`,
    )
    .all(...params)
    .map((row) => /** @type {ActionItem} */ (parseJson(row.payload)))

  let filtered = filterActionItemsInMemory(query, rows)
  if (uniqueProductKeys.length > 1) {
    filtered = filtered.filter((item) => uniqueProductKeys.includes(item.productKey || ''))
  }
  if (uniqueStatuses.length > 1) {
    filtered = filtered.filter((item) => uniqueStatuses.includes(item.status))
  }

  return { uniqueProductKeys, uniqueStatuses, items: filtered }
}

/**
 * @param {ActionItem[]} items
 * @returns {ActionItem[]}
 */
function prepareActionItemsResponse(items) {
  const ticketIds = items.flatMap((item) => item.linkedRequirementTicketIds || [])
  const progressById = requirementTicketProgressRepository.getProgressByTicketIds(ticketIds)
  const mappingByWorkflowStatus = requirementTicketProgressRepository.getStatusMappingMap()

  return items.map((item) => {
    const warned = applyActionItemWarningLevel(item)
    if (!hasRequirementTicketLinks(warned)) return warned
    return enrichActionItemWithRequirementProgress(warned, progressById, mappingByWorkflowStatus)
  })
}

/**
 * @param {ActionItem} item
 * @returns {ActionItem}
 */
function prepareActionItemResponse(item) {
  const [enriched] = prepareActionItemsResponse([item])
  return enriched
}

/**
 * @param {ActionItemListQuery} [query]
 * @returns {ActionItemListResult}
 */
function listActionItems(query = {}) {
  const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 500)
  const offset = Math.max(Number(query.offset) || 0, 0)
  const { items: filtered } = getFilteredActionItems(query)
  const total = filtered.length
  const items = prepareActionItemsResponse(filtered.slice(offset, offset + limit))

  return { items, total, limit, offset }
}

/**
 * 问题压降视图：全库工单（投诉+咨询）按问题签名聚合，叠加全量举措的前后对比。
 * 全库直读：不经过 listActionItems 的 500 出口钳制、不绑定洞察周期，
 * 修复部署环境（API 模式）下前端按周期加载导致跨周期工单匹配失败、产品行缺失的回归。
 * 产品目录刷新（loadManagedProductCatalog）由路由层负责，本函数同步读进程内缓存。
 * @returns {{ problems: ReturnType<typeof buildProblemCentricView>['problems'] }}
 */
function buildProblemReductionView() {
  const { records } = storageRepository.listRecords({
    dataSourceTypes: ['complaint_ticket', 'consultation_ticket'],
  })
  const { items: actions } = getFilteredActionItems({})
  return buildProblemCentricView(actions, records, buildProductNameByKeyMap())
}

/**
 * @param {string} id
 * @returns {ActionItem | null}
 */
function getActionItem(id) {
  const row = getDb().prepare('SELECT payload FROM action_items WHERE id = ?').get(id)
  if (!row) return null
  return prepareActionItemResponse(/** @type {ActionItem} */ (parseJson(row.payload)))
}

/**
 * @typedef {Object} PutActionItemOptions
 * @property {number} [expectedRevision]
 * @property {{ userId: string; username: string }} [actor]
 * @property {boolean} [skipConflictCheck]
 */

/**
 * @param {ActionItem} item
 * @param {PutActionItemOptions} [options]
 * @returns {ActionItem}
 */
function putActionItem(item, options = {}) {
  const db = getDb()
  const existing = getActionItem(item.id)
  const currentRevision = getActionItemRevision(existing)

  if (
    options.skipConflictCheck !== true &&
    options.expectedRevision != null &&
    options.expectedRevision !== currentRevision
  ) {
    const err = new Error('举措已被他人更新，请刷新后重试')
    err.code = ACTION_ITEM_CONFLICT_CODE
    err.current = existing
    err.currentRevision = currentRevision
    throw err
  }

  const withMeta = applyActionItemWriteMetadata(item, {
    previousRevision: currentRevision,
    actor: options.actor ?? null,
  })
  const warned = applyActionItemWarningLevel(withMeta)
  const idx = actionItemIndexFields(warned)
  db.prepare(
    `INSERT OR REPLACE INTO action_items
      (id, product_key, product_name, status, source, first_proposed_at, schedule_at, warning_level, payload)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    warned.id,
    idx.productKey,
    idx.productName,
    idx.status,
    idx.source,
    idx.firstProposedAt,
    idx.scheduleAt,
    idx.warningLevel,
    stringifyJson(warned),
  )
  bumpDataRevision()
  return prepareActionItemResponse(warned)
}

/**
 * @param {string} id
 * @returns {boolean}
 */
function deleteActionItem(id) {
  const trimmed = String(id ?? '').trim()
  if (!trimmed) return false

  storageRepository.clearRecordActionReferences(trimmed)
  // 生命周期联动（2026-11-25）：摘除留观问题指向该举措的 promotedTo 引用，防悬挂死链
  observationRepository.clearPromotedToByActionItemId(trimmed)

  const result = getDb().prepare('DELETE FROM action_items WHERE id = ?').run(trimmed)
  if (result.changes > 0) bumpDataRevision()
  return result.changes > 0
}

/**
 * @param {ActionItemListQuery} [query]
 * @returns {Record<ActionItemStatus, number>}
 */
function countActionItemsByStatus(query = {}) {
  const { items } = getFilteredActionItems(query)
  /** @type {Record<ActionItemStatus, number>} */
  const counts = createEmptyActionItemStatusCounts()
  for (const item of items) {
    if (isActionItemStatus(item.status)) counts[item.status] += 1
  }
  return counts
}

/**
 * @typedef {Object} ActionItemProductStatusRow
 * @property {string} productKey
 * @property {string} productName
 * @property {Record<ActionItemStatus, number>} counts
 * @property {Record<ActionItemStatus, number>} linkedFeedbackCounts
 * @property {number} total
 * @property {number} linkedFeedbackTotal
 */

/**
 * @param {ActionItemListQuery} [query]
 * @returns {ActionItemProductStatusRow[]}
 */
function aggregateActionItemsByProductStatus(query = {}) {
  const { items } = getFilteredActionItems(query)
  const periodTicketIdSet = query.insightPeriodId?.trim()
    ? getTicketIdsForInsightPeriod(query.insightPeriodId)
    : null
  return aggregateActionItemsByProductStatusDomain(items, {
    periodTicketIdSet,
    productNameByKey: buildProductNameByKeyMap(),
    // 12-21 跨档关联同步：关联反馈数并入回访/溯源条数（与列表「关联反馈」列同口径）
    postUseLinkedCountByActionId: countPostUseLinksByActionId(items),
  })
}

/**
 * 举措 → 回访/溯源关联条数（12-21 跨档关联同步：汇总图关联反馈数的回访/溯源部分）。
 * 溯源 + 回访各全量扫一遍后按 actionId 计数，口径与 listPostUseActionSourcesBatch 一致；
 * 巡检档不挂回访/溯源，直接跳过。只在范围内存在非巡检档举措时才扫描。
 * @param {ActionItem[]} items
 * @returns {Map<string, number>}
 */
function countPostUseLinksByActionId(items) {
  /** @type {Map<string, number>} */
  const counts = new Map()
  const wanted = new Set(
    items.filter((item) => (item.source || 'ticket') !== 'api_patrol').map((item) => item.id),
  )
  if (!wanted.size) return counts
  for (const entry of Object.values(listPostUseActionSourcesAll()).flat()) {
    for (const id of normalizePostUseActionIds(entry?.actionIds, entry?.actionId)) {
      if (wanted.has(id)) counts.set(id, (counts.get(id) || 0) + 1)
    }
  }
  return counts
}

/**
 * 影响产品名去重清单（12-15 需求6「范围实存」选项口径）：当前 query 范围内
 * 全部举措的影响产品名并集，有序去重——「选得到的必然筛得到」。
 * @param {ActionItemListQuery} [query]
 * @returns {string[]}
 */
function listImpactedProductNames(query = {}) {
  const { items } = getFilteredActionItems(query)
  const namesByActionId = buildImpactedProductNamesForActionItems(items)
  /** @type {Set<string>} */
  const names = new Set()
  for (const set of namesByActionId.values()) {
    for (const name of set) names.add(name)
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'zh-CN'))
}

function getTicketIdToDataSourceMap() {
  const { records } = storageRepository.listRecords({})
  /** @type {Map<string, import('../src/domain/enums.js').DataSourceType>} */
  const map = new Map()
  for (const record of records) {
    const ticketId = record.ticketId?.trim()
    if (!ticketId || !record.dataSourceType || map.has(ticketId)) continue
    map.set(ticketId, record.dataSourceType)
  }
  return map
}

/**
 * @param {{ actionId: string; ticketId: string }[]} links
 * @param {{ actor?: import('../src/domain/actionItemRevision.js').ActionItemUpdatedBy | null }} [options]
 * @returns {{ updated: number; items: ActionItem[] }}
 */
function unlinkTicketsFromActionItems(links, options = {}) {
  /** @type {ActionItem[]} */
  const items = []
  let updated = 0
  const ticketIdToSource = getTicketIdToDataSourceMap()

  for (const link of links) {
    const actionId = String(link.actionId ?? '').trim()
    const ticketId = String(link.ticketId ?? '').trim()
    if (!actionId || !ticketId) continue

    const existing = getActionItem(actionId)
    if (!existing) continue
    if (!(existing.linkedTicketIds || []).includes(ticketId)) continue

    const unlinked = unlinkTicketFromActionItem(existing, ticketId)
    const next = recomputeActionItemLinkedDataSources(unlinked, ticketIdToSource)
    putActionItem(next, { actor: options.actor ?? null })
    items.push(next)
    updated += 1
  }

  return { updated, items }
}

export const actionItemRepository = {
  listActionItems,
  getActionItem,
  putActionItem,
  deleteActionItem,
  countActionItemsByStatus,
  aggregateActionItemsByProductStatus,
  listImpactedProductNames,
  unlinkTicketsFromActionItems,
  buildProblemReductionView,
}
