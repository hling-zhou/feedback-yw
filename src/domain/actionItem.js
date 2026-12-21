import { randomId } from '../lib/randomId.js'
import { localDateToday } from '../lib/dateTimeDisplay.js'
import { linkedTicketIdsInPeriod } from './actionItemPeriodFilter.js'
import { hasRequirementTicketLinks } from './requirementTicketProgress.js'
import {
  ACTION_ITEM_TERMINAL_CLEAR_SCHEDULE_STATUSES,
  actionItemStatusRequiresEmptySchedule,
  applyActionItemStatusSideEffects,
  isActionItemLocked,
  listSelectableActionItemStatuses,
  validateActionItemPatchAllowed,
  validateActionItemScheduleForStatus,
  validateActionItemStatusTransition,
} from './actionItemStatusRules.js'

export {
  ACTION_ITEM_ALLOWED_STATUS_TRANSITIONS,
  ACTION_ITEM_LOCKED_STATUSES,
  ACTION_ITEM_NO_SCHEDULE_STATUSES,
  ACTION_ITEM_TERMINAL_CLEAR_SCHEDULE_STATUSES,
  actionItemStatusRequiresEmptySchedule,
  actionItemStatusRequiresSchedule,
  isActionItemLocked,
  listSelectableActionItemStatuses,
  validateActionItemScheduleForStatus,
  validateActionItemRequirementLinkPatchAllowed,
  willHaveRequirementTicketLinks,
} from './actionItemStatusRules.js'
/**
 * 举措库 ActionItem — 领域模型与状态规则。
 * @see docs/DESIGN-20260601-1.md §3.4
 */

/** @typedef {'pending_evaluation' | 'in_progress' | 'completed' | 'suspended' | 'not_implemented' | 'abnormal_terminated'} ActionItemStatus */
/** @typedef {'none' | 'orange' | 'red'} ActionItemWarningLevel */

/**
 * @typedef {Object} ActionItem
 * @property {string} id
 * @property {string} [productKey]
 * @property {string} [productName]
 * @property {string} content
 * @property {string} [detail] - 举措详情（可选）
 * @property {ActionItemStatus} status
 * @property {'ticket' | 'post_use' | 'observation' | 'api_patrol'} [source] - 举措来源（ticket=投诉/咨询，post_use=用后即评，observation=留观问题升级，api_patrol=API巡检）
 * @property {string} [firstProposedAt] - ISO date (YYYY-MM-DD)
 * @property {string} [scheduleAt] - 排期展示文本
 * @property {string} [completedAt] - 实际完成时间 YYYY-MM-DD（仅 completed 态有值；切换到 completed 时自动写入当天，允许人工修正；压降分析锚点优先用此值，2026-11-25 拍板）
 * @property {string} [painPointSnapshot]
 * @property {string} [problemTypeSnapshot]
 * @property {string} [journeyL1Snapshot]
 * @property {string} [journeyL2Snapshot]
 * @property {string[]} [linkedTicketIds]
 * @property {string[]} [linkedRequirementTicketIds] - 关联需求工单号（可选，可多个）
 * @property {import('./enums.js').DataSourceType[]} [linkedDataSources]
 * @property {string[]} [linkedInsightIds]
 * @property {string[]} [evidenceRecordIds]
 * @property {{ issueId: string, promotedAt: string }} [promotedFromObservation] 由留观问题升级的回链（见 ActionItemDrawer 留观证据区块）
 * @property {string} [insightTheme]
 * @property {{ period?: string; metric?: string; value?: number; baseline?: number; unit?: string }} [triggerMetric]
 * @property {{ status?: string; label?: string; explanation?: string }} [recoveryValidation]
 * @property {boolean} [scheduleChanged]
 * @property {ActionItemWarningLevel} [warningLevel]
 * @property {number} [recordRevision] - 乐观锁版本
 * @property {{ userId: string; username: string; displayName?: string }} [updatedBy]
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/** @type {ActionItemStatus[]} */
export const ACTION_ITEM_STATUSES = [
  'pending_evaluation',
  'in_progress',
  'completed',
  'suspended',
  'not_implemented',
  'abnormal_terminated',
]

/** @type {Record<ActionItemStatus, string>} */
export const ACTION_ITEM_STATUS_LABELS = {
  pending_evaluation: '待评估',
  in_progress: '进行中',
  completed: '已完成',
  suspended: '挂起',
  not_implemented: '不予实施',
  abnormal_terminated: '异常终止',
}

/**
 * 举措档位（source）展示名单源：「产品举措与进展」下的档名（2026-11-24 拍板）。
 * 导入模板填写说明 / 导出 Excel「来源」列 / 页面档切换与添加弹窗共用，禁各处自写。
 * observation（留观问题升级）不在手动档选项内，仅供导出回显与导入往返识别。
 * @type {Record<NonNullable<ActionItem['source']>, string>}
 */
export const ACTION_ITEM_SOURCE_LABELS = {
  ticket: '投诉/咨询',
  post_use: '用后即评',
  observation: '留观问题',
  api_patrol: 'API巡检',
}

/**
 * @param {ActionItemStatus} current
 * @returns {{ value: ActionItemStatus; label: string }[]}
 */
export function getActionItemStatusSelectOptions(current) {
  return listSelectableActionItemStatuses(current).map((value) => ({
    value,
    label: ACTION_ITEM_STATUS_LABELS[value],
  }))
}

/**
 * @returns {Record<ActionItemStatus, number>}
 */
export function createEmptyActionItemStatusCounts() {
  return Object.fromEntries(ACTION_ITEM_STATUSES.map((status) => [status, 0]))
}

/**
 * @param {Record<ActionItemStatus, number> | null | undefined} counts
 */
export function computeActionItemCompletionRate(counts) {
  const total = ACTION_ITEM_STATUSES.reduce((sum, status) => sum + (counts?.[status] ?? 0), 0)
  if (!total) return 0
  return Math.round(((counts?.completed ?? 0) / total) * 1000) / 10
}

/** @param {ActionItemStatus} status */
export function actionItemStatusLinkedFeedbackLabel(status) {
  return `${ACTION_ITEM_STATUS_LABELS[status]}(关联反馈)`
}

/** @type {ActionItemWarningLevel[]} */
export const ACTION_ITEM_WARNING_LEVELS = ['none', 'orange', 'red']

export const ACTION_ITEM_CONTENT_MAX_LENGTH = 500
export const ACTION_ITEM_DETAIL_MAX_LENGTH = 1000

/** POST /api/actions 请求体允许的字段 */
export const ACTION_ITEM_CREATE_BODY_KEYS = [
  'content',
  'detail',
  'productKey',
  'productName',
  'status',
  'firstProposedAt',
  'scheduleAt',
  'completedAt',
  'painPointSnapshot',
  'problemTypeSnapshot',
  'journeyL1Snapshot',
  'journeyL2Snapshot',
  'linkedTicketIds',
  'linkedRequirementTicketIds',
  'linkedDataSources',
  'linkedInsightIds',
  'evidenceRecordIds',
  'insightTheme',
  'triggerMetric',
  'recoveryValidation',
  'scheduleChanged',
  'warningLevel',
  'source',
]

/**
 * 裁剪为 API 创建 schema 允许的字段（去掉 id / createdAt 等）。
 *
 * @param {Partial<ActionItem>} input
 * @returns {Partial<ActionItem>}
 */
export function toActionItemCreateBody(input) {
  /** @type {Partial<ActionItem>} */
  const out = {}
  for (const key of ACTION_ITEM_CREATE_BODY_KEYS) {
    if (input[key] !== undefined) {
      if (
        (key === 'linkedInsightIds' || key === 'evidenceRecordIds') &&
        Array.isArray(input[key]) &&
        input[key].length === 0
      ) continue
      if (key === 'insightTheme' && !String(input[key] ?? '').trim()) continue
      // @ts-expect-error indexed assign
      out[key] = input[key]
    }
  }
  return out
}

/**
 * @param {string | undefined | null} scheduleAt
 * @returns {ActionItemStatus}
 */
export function deriveActionItemStatusFromSchedule(scheduleAt) {
  return String(scheduleAt ?? '').trim() ? 'in_progress' : 'pending_evaluation'
}

/**
 * 排期「变更」标签：仅当原排期非空且与新值不同时为 true（空→有值不算变更）。
 *
 * @param {string | undefined | null} previousScheduleAt
 * @param {string | undefined | null} nextScheduleAt
 */
export function computeScheduleChanged(previousScheduleAt, nextScheduleAt) {
  const previous = String(previousScheduleAt ?? '').trim()
  const next = String(nextScheduleAt ?? '').trim()
  if (!previous) return false
  return previous !== next
}

/**
 * @param {unknown} value
 * @returns {value is ActionItemStatus}
 */
export function isActionItemStatus(value) {
  return typeof value === 'string' && ACTION_ITEM_STATUSES.includes(/** @type {ActionItemStatus} */ (value))
}

/**
 * @param {unknown} value
 * @returns {value is ActionItemWarningLevel}
 */
export function isActionItemWarningLevel(value) {
  return (
    typeof value === 'string' &&
    ACTION_ITEM_WARNING_LEVELS.includes(/** @type {ActionItemWarningLevel} */ (value))
  )
}

/**
 * @param {Partial<ActionItem>} input
 * @returns {ActionItem}
 */
export function normalizeActionItem(input) {
  const now = new Date().toISOString()
  const scheduleAt = String(input.scheduleAt ?? '').trim()
  const status = isActionItemStatus(input.status)
    ? input.status
    : deriveActionItemStatusFromSchedule(scheduleAt)

  return {
    id: String(input.id ?? '').trim(),
    productKey: String(input.productKey ?? '').trim(),
    productName: String(input.productName ?? '').trim(),
    content: String(input.content ?? '').trim(),
    detail: String(input.detail ?? '').trim().slice(0, ACTION_ITEM_DETAIL_MAX_LENGTH),
    status,
    source: input.source === 'post_use' || input.source === 'observation' || input.source === 'api_patrol' ? input.source : 'ticket',
    firstProposedAt: String(input.firstProposedAt ?? '').trim(),
    scheduleAt,
    completedAt: status === 'completed' ? String(input.completedAt ?? '').trim() : '',
    painPointSnapshot: String(input.painPointSnapshot ?? '').trim(),
    problemTypeSnapshot: String(input.problemTypeSnapshot ?? '').trim(),
    journeyL1Snapshot: String(input.journeyL1Snapshot ?? '').trim(),
    journeyL2Snapshot: String(input.journeyL2Snapshot ?? '').trim(),
    linkedTicketIds: Array.isArray(input.linkedTicketIds)
      ? input.linkedTicketIds.map((id) => String(id).trim()).filter(Boolean)
      : [],
    linkedRequirementTicketIds: Array.isArray(input.linkedRequirementTicketIds)
      ? input.linkedRequirementTicketIds.map((id) => String(id).trim()).filter(Boolean)
      : [],
    linkedDataSources: Array.isArray(input.linkedDataSources)
      ? input.linkedDataSources.filter(Boolean)
      : [],
    linkedInsightIds: Array.isArray(input.linkedInsightIds)
      ? input.linkedInsightIds.map((id) => String(id).trim()).filter(Boolean)
      : [],
    evidenceRecordIds: Array.isArray(input.evidenceRecordIds)
      ? input.evidenceRecordIds.map((id) => String(id).trim()).filter(Boolean)
      : [],
    insightTheme: String(input.insightTheme ?? '').trim(),
    triggerMetric: input.triggerMetric && typeof input.triggerMetric === 'object' ? input.triggerMetric : undefined,
    recoveryValidation: input.recoveryValidation && typeof input.recoveryValidation === 'object' ? input.recoveryValidation : undefined,
    scheduleChanged: Boolean(input.scheduleChanged),
    warningLevel: isActionItemWarningLevel(input.warningLevel) ? input.warningLevel : 'none',
    createdAt: input.createdAt || now,
    updatedAt: input.updatedAt || now,
  }
}

/**
 * @param {Partial<ActionItem>} input
 * @returns {{ ok: true; item: ActionItem } | { ok: false; error: string }}
 */
export function validateActionItemCreate(input) {
  const content = String(input.content ?? '').trim()
  if (!content) return { ok: false, error: '举措内容不能为空' }
  if (content.length > ACTION_ITEM_CONTENT_MAX_LENGTH) {
    return { ok: false, error: `举措内容不能超过 ${ACTION_ITEM_CONTENT_MAX_LENGTH} 字` }
  }
  if (input.status != null && !isActionItemStatus(input.status)) {
    return { ok: false, error: '无效的举措状态' }
  }
  // completedAt 口径（11-25 拍板）：仅 completed 态可带——校验必须看原始输入
  // （normalize 会把非 completed 态的 completedAt 静默清空，先校验后归一否则漏检）。
  const rawStatus = input.status ?? deriveActionItemStatusFromSchedule(String(input.scheduleAt ?? '').trim())
  const rawCompletedAt = String(input.completedAt ?? '').trim()
  if (rawStatus !== 'completed' && rawCompletedAt) {
    return { ok: false, error: `「${ACTION_ITEM_STATUS_LABELS[rawStatus] ?? rawStatus}」不能填写实际完成时间（仅已完成举措可填）` }
  }
  if (rawStatus === 'completed' && rawCompletedAt && !/^\d{4}-\d{2}-\d{2}$/.test(rawCompletedAt)) {
    return { ok: false, error: '实际完成时间格式须为 YYYY-MM-DD' }
  }
  const item = normalizeActionItem({
    ...input,
    id: input.id || randomId(),
    firstProposedAt: input.firstProposedAt || localDateToday(),
  })
  if (!item.id) return { ok: false, error: '缺少举措 ID' }
  if (actionItemStatusRequiresEmptySchedule(item.status) && item.scheduleAt) {
    return {
      ok: false,
      error: `「${ACTION_ITEM_STATUS_LABELS[item.status]}」不能填写排期`,
    }
  }
  const scheduleRequiredError = validateActionItemScheduleForStatus(item.status, item.scheduleAt)
  if (scheduleRequiredError) return { ok: false, error: scheduleRequiredError }
  // completedAt 口径（11-25 拍板）：仅 completed 态可带；completed 建议带（批量导入 B 通道），
  // 不带则此处不自动补（切换态的自动记录走 PATCH 副作用），保持创建语义=导入如实。
  if (item.status !== 'completed' && item.completedAt) {
    return { ok: false, error: `「${ACTION_ITEM_STATUS_LABELS[item.status]}」不能填写实际完成时间（仅已完成举措可填）` }
  }
  if (item.status === 'completed' && item.completedAt && !/^\d{4}-\d{2}-\d{2}$/.test(item.completedAt)) {
    return { ok: false, error: '实际完成时间格式须为 YYYY-MM-DD' }
  }
  return { ok: true, item }
}

/**
 * @param {ActionItem} existing
 * @param {Partial<ActionItem>} patch
 * @returns {{ ok: true; item: ActionItem } | { ok: false; error: string }}
 */
export function mergeActionItemPatch(existing, patch) {
  const patchAllowedError = validateActionItemPatchAllowed(existing, patch)
  if (patchAllowedError) return { ok: false, error: patchAllowedError }

  if (patch.content != null) {
    const content = String(patch.content).trim()
    if (!content) return { ok: false, error: '举措内容不能为空' }
    if (content.length > ACTION_ITEM_CONTENT_MAX_LENGTH) {
      return { ok: false, error: `举措内容不能超过 ${ACTION_ITEM_CONTENT_MAX_LENGTH} 字` }
    }
  }
  if (patch.status != null && !isActionItemStatus(patch.status)) {
    return { ok: false, error: '无效的举措状态' }
  }
  if (patch.warningLevel != null && !isActionItemWarningLevel(patch.warningLevel)) {
    return { ok: false, error: '无效的预警级别' }
  }

  if (patch.status != null && patch.status !== existing.status) {
    const transitionError = validateActionItemStatusTransition(existing.status, patch.status)
    if (transitionError) {
      const fromLabel = ACTION_ITEM_STATUS_LABELS[existing.status]
      const toLabel = ACTION_ITEM_STATUS_LABELS[patch.status]
      return {
        ok: false,
        error: `不能从「${fromLabel}」变更为「${toLabel}」`,
      }
    }
  }

  let effectivePatch = { ...patch }
  if (patch.status != null) {
    effectivePatch = applyActionItemStatusSideEffects(effectivePatch, patch.status)
  }

  const scheduleAt =
    effectivePatch.scheduleAt !== undefined
      ? String(effectivePatch.scheduleAt ?? '').trim()
      : String(existing.scheduleAt ?? '').trim()
  const scheduleChanged =
    effectivePatch.scheduleChanged !== undefined
      ? Boolean(effectivePatch.scheduleChanged)
      : effectivePatch.scheduleAt !== undefined
        ? Boolean(existing.scheduleChanged) ||
          computeScheduleChanged(existing.scheduleAt, scheduleAt)
        : Boolean(existing.scheduleChanged)

  let status = effectivePatch.status ?? existing.status
  if (
    effectivePatch.scheduleAt !== undefined &&
    effectivePatch.status == null &&
    !isActionItemLocked(existing.status) &&
    !hasRequirementTicketLinks(existing)
  ) {
    if (scheduleAt) {
      status = deriveActionItemStatusFromSchedule(scheduleAt)
    } else {
      status = 'pending_evaluation'
    }
  }

  if (actionItemStatusRequiresEmptySchedule(status) && scheduleAt) {
    return { ok: false, error: `「${ACTION_ITEM_STATUS_LABELS[status]}」不能填写排期` }
  }

  const scheduleRequiredError = validateActionItemScheduleForStatus(status, scheduleAt)
  if (scheduleRequiredError) return { ok: false, error: scheduleRequiredError }

  if (ACTION_ITEM_TERMINAL_CLEAR_SCHEDULE_STATUSES.includes(status)) {
    effectivePatch = applyActionItemStatusSideEffects(effectivePatch, status)
  }

  const finalScheduleAt = actionItemStatusRequiresEmptySchedule(status) ? '' : scheduleAt

  const linkedTicketIds =
    effectivePatch.linkedTicketIds !== undefined
      ? effectivePatch.linkedTicketIds.map((id) => String(id).trim()).filter(Boolean)
      : existing.linkedTicketIds

  const linkedRequirementTicketIds =
    effectivePatch.linkedRequirementTicketIds !== undefined
      ? effectivePatch.linkedRequirementTicketIds.map((id) => String(id).trim()).filter(Boolean)
      : existing.linkedRequirementTicketIds

  const item = normalizeActionItem({
    ...existing,
    ...effectivePatch,
    id: existing.id,
    createdAt: existing.createdAt,
    scheduleAt: finalScheduleAt,
    scheduleChanged,
    status,
    linkedTicketIds,
    linkedRequirementTicketIds,
    warningLevel: ACTION_ITEM_TERMINAL_CLEAR_SCHEDULE_STATUSES.includes(status)
      ? 'none'
      : effectivePatch.warningLevel ?? existing.warningLevel,
    updatedAt: new Date().toISOString(),
  })

  return { ok: true, item }
}

/**
 * @param {ActionItem} item
 * @param {string} ticketId
 * @param {import('./enums.js').DataSourceType} [dataSourceType]
 * @returns {ActionItem}
 */
export function linkTicketToActionItem(item, ticketId, dataSourceType) {
  const tid = String(ticketId ?? '').trim()
  if (!tid) return item

  const linkedTicketIds = [...(item.linkedTicketIds || [])]
  if (!linkedTicketIds.includes(tid)) linkedTicketIds.push(tid)

  /** @type {import('./enums.js').DataSourceType[]} */
  const linkedDataSources = [...(item.linkedDataSources || [])]
  if (dataSourceType && !linkedDataSources.includes(dataSourceType)) {
    linkedDataSources.push(dataSourceType)
  }

  return normalizeActionItem({
    ...item,
    linkedTicketIds,
    linkedDataSources,
    updatedAt: new Date().toISOString(),
  })
}

/**
 * @param {ActionItem} item
 * @param {string} ticketId
 * @returns {ActionItem}
 */
export function unlinkTicketFromActionItem(item, ticketId) {
  const tid = String(ticketId ?? '').trim()
  if (!tid) return item
  const previous = item.linkedTicketIds || []
  if (!previous.includes(tid)) return item

  const linkedTicketIds = previous.filter((id) => id !== tid)
  return applyActionItemTicketLinkState(item, linkedTicketIds, item.linkedDataSources)
}

/**
 * 解关联或重算关联工单后，同步 linkedDataSources 与快照字段。
 *
 * @param {ActionItem} item
 * @param {string[]} linkedTicketIds
 * @param {import('./enums.js').DataSourceType[]} [linkedDataSources]
 * @returns {ActionItem}
 */
export function applyActionItemTicketLinkState(item, linkedTicketIds, linkedDataSources) {
  const ids = linkedTicketIds.map((id) => String(id).trim()).filter(Boolean)
  if (!ids.length) {
    return normalizeActionItem({
      ...item,
      linkedTicketIds: [],
      linkedDataSources: [],
      painPointSnapshot: '',
      problemTypeSnapshot: '',
      journeyL1Snapshot: '',
      journeyL2Snapshot: '',
      updatedAt: new Date().toISOString(),
    })
  }

  return normalizeActionItem({
    ...item,
    linkedTicketIds: ids,
    linkedDataSources: linkedDataSources ?? item.linkedDataSources ?? [],
    updatedAt: new Date().toISOString(),
  })
}

/**
 * 按仍关联的工单号重算来源列表。
 *
 * @param {ActionItem} item
 * @param {Map<string, import('./enums.js').DataSourceType>} ticketIdToSource
 * @returns {ActionItem}
 */
export function recomputeActionItemLinkedDataSources(item, ticketIdToSource) {
  const ids = item.linkedTicketIds || []
  /** @type {import('./enums.js').DataSourceType[]} */
  const linkedDataSources = []
  for (const id of ids) {
    const source = ticketIdToSource.get(id)
    if (source && !linkedDataSources.includes(source)) linkedDataSources.push(source)
  }
  return applyActionItemTicketLinkState(item, ids, linkedDataSources)
}

/**
 * 举措展示用产品名：优先产品配置（productKey），回退存库 productName。
 *
 * @param {{ productKey?: string; productName?: string }} item
 * @param {Map<string, string> | undefined} [productNameByKey]
 */
export function resolveActionItemProductDisplayName(item, productNameByKey) {
  const productKey = item.productKey?.trim()
  if (productKey && productNameByKey?.size) {
    const fromCatalog = productNameByKey.get(productKey)?.trim()
    if (fromCatalog) return fromCatalog
  }
  return item.productName?.trim() || productKey || '未标注产品'
}

/**
 * 举措的回访/溯源关联条数（12-21 跨档关联同步：汇总图关联反馈数的回访/溯源部分）。
 * 巡检档不挂回访/溯源，恒 0；其余档从调用方预聚合结果取值（缺省 0）。
 * @param {ActionItem} item
 * @param {Map<string, number> | Record<string, number> | undefined} postUseLinkedCountByActionId
 * @returns {number}
 */
export function resolvePostUseLinkedCount(item, postUseLinkedCountByActionId) {
  if ((item.source || 'ticket') === 'api_patrol') return 0
  if (!postUseLinkedCountByActionId) return 0
  const raw =
    postUseLinkedCountByActionId instanceof Map
      ? postUseLinkedCountByActionId.get(item.id)
      : postUseLinkedCountByActionId[item.id]
  return Number(raw) || 0
}

/**
 * 前端兜底：按产品 × 状态聚合（与 server/actionItemRepository 逻辑一致）。
 * 关联反馈数 = 本周期工单数 + 回访/溯源关联条数（12-21 跨档关联同步：与列表「关联反馈」列同口径）；
 * 回访/溯源条数由调用方按举措 ID 预聚合后经 postUseLinkedCountByActionId 传入（缺省 = 不计入，仅工单）。
 * @param {ActionItem[]} items
 * @param {{ periodTicketIdSet?: Set<string> | null; productNameByKey?: Map<string, string>; postUseLinkedCountByActionId?: Map<string, number> | Record<string, number> }} [options]
 * @returns {{ productKey: string; productName: string; counts: Record<ActionItemStatus, number>; linkedFeedbackCounts: Record<ActionItemStatus, number>; total: number; linkedFeedbackTotal: number; rate: number }[]}
 */
export function aggregateActionItemsByProductStatus(items, options = {}) {
  const { periodTicketIdSet, productNameByKey, postUseLinkedCountByActionId } = options
  /** @type {Map<string, { productKey: string; productName: string; counts: Record<ActionItemStatus, number>; linkedFeedbackCounts: Record<ActionItemStatus, number>; total: number; linkedFeedbackTotal: number; rate: number }>} */
  const map = new Map()

  for (const item of items || []) {
    const productKey = item.productKey?.trim() || '_unknown'
    const productName = resolveActionItemProductDisplayName(
      { productKey, productName: item.productName },
      productNameByKey,
    )
    let row = map.get(productKey)
    if (!row) {
      row = {
        productKey,
        productName,
        counts: createEmptyActionItemStatusCounts(),
        linkedFeedbackCounts: createEmptyActionItemStatusCounts(),
        total: 0,
        linkedFeedbackTotal: 0,
        rate: 0,
      }
      map.set(productKey, row)
    }
    if (ACTION_ITEM_STATUSES.includes(item.status)) {
      row.counts[item.status] += 1
      row.total += 1
      const feedbackCount =
        linkedTicketIdsInPeriod(item.linkedTicketIds, periodTicketIdSet).length +
        resolvePostUseLinkedCount(item, postUseLinkedCountByActionId)
      row.linkedFeedbackCounts[item.status] += feedbackCount
      row.linkedFeedbackTotal += feedbackCount
    }
  }

  return [...map.values()]
    .map((row) => ({
      ...row,
      rate: row.total ? Math.round(((row.counts.completed || 0) / row.total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => {
      if (b.total !== a.total) return b.total - a.total
      return a.productName.localeCompare(b.productName, 'zh-CN')
    })
}

/**
 * 举措删除确认提示（2026-11-25 拍板：删除限制放开，全部可删但走二次确认）。
 * 关联反馈工单数 = linkedTicketIds 长度；「关联反馈」展示列同源（Actions.jsx resolveLinkedTicketIds
 * 在无周期过滤时即 linkedTicketIds）。禁用判据已移除——linkedDataSources 是来源标签
 * （TicketDashboardView createAction 等路径在无工单时也会塞值），把它当删除判据
 * 产生过「关联反馈列为空却提示已关联」的误报（先例：改善「配额申请与提升」，11-24 数据实证）。
 *
 * @param {ActionItem} item
 * @returns {number} 该举措关联的反馈工单数（用于删除确认文案）
 */
export function countActionItemLinkedFeedbackTickets(item) {
  return (item?.linkedTicketIds || []).map((id) => String(id).trim()).filter(Boolean).length
}
