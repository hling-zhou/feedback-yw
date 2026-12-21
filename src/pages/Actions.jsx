import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Alert,
  Button,
  DatePicker,
  Dropdown,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Segmented,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd'
import {
  DownloadOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import dayjs from 'dayjs'
import { PageHeader } from './Dashboard.shared.jsx'
import {
  ACTION_ITEM_STATUSES,
  ACTION_ITEM_STATUS_LABELS,
  ACTION_ITEM_SOURCE_LABELS,
  ACTION_ITEM_CONTENT_MAX_LENGTH,
  ACTION_ITEM_DETAIL_MAX_LENGTH,
  aggregateActionItemsByProductStatus,
  computeActionItemCompletionRate,
  countActionItemLinkedFeedbackTickets,
  createEmptyActionItemStatusCounts,
  getActionItemStatusSelectOptions,
  isActionItemLocked,
  resolveActionItemProductDisplayName,
  actionItemStatusRequiresEmptySchedule,
  actionItemStatusRequiresSchedule,
} from '../domain/actionItem.js'
import {
  ACTIONS_PAGE_SUBTITLE_HINT,
  REQUIREMENT_TICKET_FIELD_TIP,
  SCHEDULE_AT_HEADER_HINT,
} from '../domain/establishedActionHints.js'
import {
  buildTicketIdSetFromRecords,
  linkedTicketIdsInPeriod,
} from '../domain/actionItemPeriodFilter.js'
import { normalizeActionSchedule } from '../domain/actionSchedule.js'
import { formatSharePercent } from '../domain/ticketTodo.js'
import {
  getActionItemStats,
  listActionItems,
  createActionItem,
  createActionItemsBatch,
  updateActionItem,
  deleteActionItem,
} from '../lib/actionItemClient.js'
import { exportActionItemsWithQuery } from '../lib/actionItemExport.js'
import { localDateToday } from '../lib/dateTimeDisplay.js'
import { buildFeedbackIndexByTicketId } from '../lib/actionItemLinkedFeedback.js'
import {
  collectMissingTicketIds,
  fetchFeedbackRecordsByTicketIds,
  mergeFeedbackIndexMaps,
} from '../lib/linkedTicketBackfill.js'
import { getApiStorageAdapter } from '../storage/apiStorageAdapter.js'
import {
  buildProductNameToKeyMap,
  parseActionItemImportWorkbook,
  parseLinkedTicketIdsCell,
  buildActionItemUpsertIndex,
} from '../lib/actionItemImport.js'
import { downloadActionItemImportTemplate } from '../lib/actionItemImportTemplate.js'
import { syncLinkedTicketCopies } from '../lib/actionItemTicketSync.js'
import { hasRequirementTicketLinks } from '../domain/requirementTicketProgress.js'
import { listProducts } from '../lib/productTaxonomy.js'
import { buildProductNameByKeyMap, getCatalogProducts } from '../lib/productCatalog.js'
import { filterRecordsForScope } from '../snapshots/recordScope.js'
import { useAuth } from '../context/AuthContext.jsx'
import { useInsights } from '../context/InsightsContext.jsx'
import { shouldShowRemoteRecordStale } from '../domain/recordRemoteStale.js'
import InsightPeriodPicker from '../components/InsightPeriodPicker.jsx'
import PermissionGate from '../components/auth/PermissionGate.jsx'
import ActionItemProductStatusChart from '../components/charts/ActionItemProductStatusChart.jsx'
import ActionItemStatusTag from '../components/tags/ActionItemStatusTag.jsx'
import ActionItemConflictModal from '../components/ActionItemConflictModal.jsx'
import ActionItemCompositeFilter from '../components/actions/ActionItemCompositeFilter.jsx'
import LinkedTicketsCell from '../components/actions/LinkedTicketsCell.jsx'
import ImpactedProductsCell from '../components/actions/ImpactedProductsCell.jsx'
import { listPostUseActionSourcesBatch } from '../lib/postUseActionClient.js'
import RequirementTicketsCell from '../components/actions/RequirementTicketsCell.jsx'
import CopyableEllipsisCell from '../components/actions/CopyableEllipsisCell.jsx'
import FeedbackDrawer from '../components/FeedbackDrawer.jsx'
import { useFeedbackDrawerSelection } from '../hooks/useFeedbackDrawerSelection.js'
import ActionItemRequirementLinkFields, {
  normalizeRequirementTicketIdsFromForm,
  toRequirementTicketFormList,
} from '../components/actions/ActionItemRequirementLinkFields.jsx'
import ActionItemDrawer from '../components/actions/ActionItemDrawer.jsx'
import {
  ACTION_FORM_MODAL_CLASS_NAMES,
  ACTION_FORM_MODAL_STYLES,
} from '../components/actions/actionFormModalStyles.js'
import GeneralizationDetailDrawer from '../components/generalization/GeneralizationDetailDrawer.jsx'
import TicketTodoTab from './TicketTodoTab.jsx'
import ProblemReductionTab from './ProblemReductionTab.jsx'
import ObservationTabWithDrawer from './ObservationTabWithDrawer.jsx'
import GeneralizationTabWithDrawer from './GeneralizationTabWithDrawer.jsx'
import PlaybookPromotionPanel from '../components/actions/PlaybookPromotionPanel.jsx'
import { confirmDiscardActionItemDrawerEdits } from '../lib/actionItemDrawerLeaveConfirm.js'
import { paginationShowTotal } from '../lib/paginationTotal.js'
import {
  actionItemFiltersToListQuery,
  buildActionItemProductFilterOptions,
  clearAllActionItemFilters,
  createEmptyActionItemFilters,
} from '../lib/actionItemFilterModel.js'
import {
  formatActionItemUpdatedAtDisplay,
  formatActionItemUpdatedByDisplay,
  getActionItemRevision,
  toActionItemConflictError,
} from '../domain/actionItemRevision.js'
import {
  buildActionItemJourneyL1FilterOptions,
  buildActionItemProblemTypeFilterOptions,
} from '../domain/actionItemDisplay.js'
import { getAnalysisEnabledProducts } from '../lib/productCatalog/analysisScope.js'

/** @typedef {import('../domain/actionItem.js').ActionItem} ActionItem */
/** @typedef {import('../domain/actionItem.js').ActionItemStatus} ActionItemStatus */

const PAGE_SIZE = 20

const FILTER_STATUS_OPTIONS = ACTION_ITEM_STATUSES.map((value) => ({
  label: ACTION_ITEM_STATUS_LABELS[value],
  value,
}))

/** 「产品举措与进展」三个档（tab）单源：Segmented / 添加弹窗来源下拉 / 列表查询共用（2026-11-24 拍板） */
const ACTION_SOURCE_SEGMENTS = [
  { label: ACTION_ITEM_SOURCE_LABELS.ticket, value: 'ticket' },
  { label: ACTION_ITEM_SOURCE_LABELS.post_use, value: 'post_use' },
  { label: ACTION_ITEM_SOURCE_LABELS.api_patrol, value: 'api_patrol' },
]

/** 添加弹窗「来源」下拉选项（档名单源派生；observation 是留观升级专属入口，不进手动档选项） */
const ACTION_SOURCE_SELECT_OPTIONS = ACTION_SOURCE_SEGMENTS.map(({ label, value }) => ({
  label,
  value,
}))

/**
 * @param {ActionItem['warningLevel']} level
 * @returns {string | undefined}
 */
function scheduleWarningClass(level) {
  if (level === 'orange') return 'text-amber-600 font-medium'
  if (level === 'red') return 'text-red-600 font-medium'
  return undefined
}

/** 「关联反馈」表头提示：按当前档各写精准语义（11-24 拍板，只需覆盖本档内容）。
 *  12-21 口径统一：各非巡检档均为「工单数 + 回访/溯源条数」，文案同步。 */
const LINKED_FEEDBACK_HEADER_HINTS = {
  ticket: '关联的投诉/咨询工单：在工单详情「确立举措」处选择本举措后自动建立关联，点击工单号可跳转原单；另含关联本举措的用后即评溯源/回访条数。',
  post_use: '关联的用后即评记录：产品部溯源与省代表回访中关联本举措的条数；投诉/咨询工单在详情「确立举措」处选择本举措后也计入，点击工单号可跳转原单。',
  api_patrol: '巡检举措不挂工单；来源失败组见举措详情抽屉。',
}
const REQUIREMENT_TICKET_HEADER_HINT = `需求工单号：${REQUIREMENT_TICKET_FIELD_TIP}`

/** 「影响产品」表头提示（12-14 需求2）：关联反馈实际覆盖的产品去重（与归属列对照） */
const IMPACTED_PRODUCTS_HEADER_HINTS = {
  ticket: '该举措关联的投诉/咨询工单实际覆盖的产品（去重），悬停查看每产品条数。',
  post_use: '关联的用后即评溯源/回访记录与投诉/咨询工单实际覆盖的产品（去重），悬停查看每产品条数。',
  api_patrol: '巡检举措不挂工单，无影响产品。',
  observation: '该举措关联记录覆盖的产品（去重）；留观纯评价类证据无产品、不计入。',
}

/**
 * @param {Object} props
 * @param {string} props.title
 * @param {string} props.hint
 * @param {import('react').ReactNode} [props.extra]
 */
function ColumnTitleWithHint({ title, hint, extra }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span>{title}</span>
      {extra}
      <Tooltip title={hint} getPopupContainer={() => document.body}>
        <span className="inline-flex cursor-help align-middle" aria-label={`${title}说明`}>
          <QuestionCircleOutlined className="text-xs text-ink-400" />
        </span>
      </Tooltip>
    </span>
  )
}

function formatTicketIdsForInput(ids) {
  return (ids || []).filter(Boolean).join('\n')
}

function parseTicketIdsFromInput(text) {
  return parseLinkedTicketIdsCell(text)
}

/** 默认 tab（无 tab 参数时） */
const ACTIONS_DEFAULT_TAB = 'ticket-todos'

/**
 * Actions 页 tab 清单 —— **唯一真源**（单源化：注册/删除 tab 只改这里）。
 * activeKey 解析白名单、URL 合法键集均从本数组派生——杜绝"items 加了、白名单漏了"的散落双写
 * （2026-11-04 教训：G1-3 注册 generalization 只加了 items 漏改白名单，Tab 点不动）。
 */
const ACTIONS_TAB_ITEMS = [
  { key: 'ticket-todos', label: '会议待办', children: <TicketTodoTab /> },
  { key: 'product', label: '产品举措与进展', children: <ProductActionsTab /> },
  { key: 'problem-reduction', label: '问题压降', children: <ProblemReductionTab /> },
  { key: 'observation', label: '留观问题', children: <ObservationTabWithDrawer /> },
  { key: 'generalization', label: '举一反三', children: <GeneralizationTabWithDrawer /> },
  { key: 'playbook', label: 'Playbook 沉淀', children: <PlaybookPromotionPanel /> },
]

/** 从唯一真源派生：合法 tab 键集（activeKey 解析用） */
const ACTIONS_TAB_KEYS = new Set(ACTIONS_TAB_ITEMS.map((item) => item.key))

/**
 * 解析 URL tab 参数 → activeKey（白名单命中才认，否则回默认 tab）。
 * @param {string | null} rawTab
 * @returns {string}
 */
function resolveActionsTabKey(rawTab) {
  return rawTab != null && ACTIONS_TAB_KEYS.has(rawTab) ? rawTab : ACTIONS_DEFAULT_TAB
}

export default function Actions() {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const rawTab = searchParams.get('tab')
  const tab = resolveActionsTabKey(rawTab)
  // 旧 tab=post-use-jira 链接重定向到反馈库 · 用后即评满意度 · 产品部溯源
  useEffect(() => {
    if (rawTab === 'post-use-jira') {
      navigate('/feedbacks?lane=post_use&view=trace', { replace: true })
    }
  }, [rawTab, navigate])
  return (
    <div className="space-y-4">
      <Tabs
        className="[&_.ant-tabs-tab]:text-[14px] [&_.ant-tabs-tab]:font-bold [&_.ant-tabs-tab-btn]:text-[14px] [&_.ant-tabs-tab-btn]:font-bold"
        activeKey={tab}
        onChange={(key) => {
          const next = new URLSearchParams(searchParams)
          if (key === ACTIONS_DEFAULT_TAB) next.delete('tab')
          else next.set('tab', key)
          setSearchParams(next, { replace: true })
        }}
        items={ACTIONS_TAB_ITEMS}
      />
    </div>
  )
}

function ProductActionsTab() {
  const { user, can } = useAuth()
  const [searchParams] = useSearchParams()
  const canEditAction = can('editRecord')
  const isAdmin = user?.role === 'admin'
  const { feedbacks, updateFeedback, retagSession, importSession, sharedBackgroundTasks, reprocessing, productCatalogMeta } =
    useInsights()
  const [items, setItems] = useState(/** @type {ActionItem[]} */ ([]))
  const [total, setTotal] = useState(0)
  const [allTotal, setAllTotal] = useState(0)
  const [allSourcesTotal, setAllSourcesTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [stats, setStats] = useState(
    /** @type {Record<ActionItemStatus, number>} */ (createEmptyActionItemStatusCounts()),
  )
  const [statsByProduct, setStatsByProduct] = useState(
    /** @type {import('../lib/actionItemClient.js').ActionItemProductStatusRow[]} */ ([]),
  )
  // 影响产品筛选选项：范围实存（stats 出口带出，当前范围内关联反馈实际覆盖的产品名去重清单）
  const [impactedProductOptions, setImpactedProductOptions] = useState(
    /** @type {{ label: string; value: string }[]} */ ([]),
  )

  const [insightPeriodId, setInsightPeriodId] = useState(
    /** @type {string | null} */ (null),
  )
  const [selectedPeriod, setSelectedPeriod] = useState(
    /** @type {import('../domain/insightPeriod.js').InsightPeriod | null} */ (null),
  )

  const [filters, setFilters] = useState(createEmptyActionItemFilters)
  const [actionSource, setActionSource] = useState(
    /** @type {'ticket' | 'post_use' | 'api_patrol'} */ ('ticket'),
  )
  const [dateRange, setDateRange] = useState(
    /** @type {[dayjs.Dayjs | null, dayjs.Dayjs | null] | null} */ (null),
  )

  const [editOpen, setEditOpen] = useState(false)
  const [editing, setEditing] = useState(/** @type {ActionItem | null} */ (null))
  const [editForm] = Form.useForm()
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState(/** @type {string | null} */ (null))
  /** false | 'own_task' | 'other'（分级提示，见 recordRemoteStale.js） */
  const [editStale, setEditStale] = useState(false)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [conflictServerItem, setConflictServerItem] = useState(/** @type {ActionItem | null} */ (null))
  const [conflictRevision, setConflictRevision] = useState(0)
  const [conflictDraft, setConflictDraft] = useState(
    /** @type {{ content: string; detail: string; status: ActionItemStatus; scheduleAt: string; linkedRequirementTicketIds: string[] } | null} */ (null),
  )
  const [forceSaving, setForceSaving] = useState(false)
  const baseRevisionRef = useRef(0)
  /** 编辑弹窗打开时的状态，用于状态下拉始终展示全部可选项 */
  const editStatusBaseRef = useRef(/** @type {ActionItemStatus | null} */ (null))
  /** 打开弹窗时「进行中」的排期（dayjs），切走再切回进行中时恢复 */
  const editScheduleAtBaseRef = useRef(/** @type {import('dayjs').Dayjs | null} */ (null))
  const [listRefreshing, setListRefreshing] = useState(false)
  // 当前页举措的回访/溯源关联（12-21 跨档关联同步）：按当前页举措 ID 批量查完，{ actionId: { traces, visits } }。
  // null = 批量数据未到（关联反馈列显示加载中）；空对象 = 已到、无关联。
  const [postUseSourcesByActionId, setPostUseSourcesByActionId] = useState(
    /** @type {Record<string, { traces: any[], visits: any[] }> | null} */ (null),
  )
  const importInputRef = useRef(/** @type {HTMLInputElement | null} */ (null))
  const stickyChromeRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  const [stickyChromeHeight, setStickyChromeHeight] = useState(0)

  useEffect(() => {
    const chrome = stickyChromeRef.current
    if (!chrome) return undefined
    const syncOffset = () => setStickyChromeHeight(chrome.offsetHeight)
    syncOffset()
    const observer = new ResizeObserver(syncOffset)
    observer.observe(chrome)
    return () => observer.disconnect()
  }, [])
  const watchedSchedule = Form.useWatch('scheduleAt', editForm)
  const watchedEditStatus = Form.useWatch('status', editForm)
  const watchedRequirementLinkEnabled = Form.useWatch('requirementLinkEnabled', editForm)

  const [addOpen, setAddOpen] = useState(false)
  const [addForm] = Form.useForm()
  const [adding, setAdding] = useState(false)
  const watchedAddStatus = Form.useWatch('status', addForm)
  const watchedAddRequirementLinkEnabled = Form.useWatch('requirementLinkEnabled', addForm)

  const [importOpen, setImportOpen] = useState(false)
  const [importPreview, setImportPreview] = useState(
    /** @type {import('../lib/actionItemImport.js').ActionItemImportWorkbookResult | null} */ (null),
  )
  /** 批量创建阶段失败明细（11-25）：行号+摘要+原因，弹窗内展示供修正 */
  const [importBatchFailures, setImportBatchFailures] = useState(
    /** @type {{ row: number; error: string }[]} */ ([]),
  )
  const [importing, setImporting] = useState(false)
  const [scopeItemsForFilters, setScopeItemsForFilters] = useState(/** @type {ActionItem[]} */ ([]))

  const editLocked = Boolean(editing && isActionItemLocked(editing.status))
  const editRequirementLinked = Boolean(watchedRequirementLinkEnabled)
  const editCoreFieldsLocked = editLocked || editRequirementLinked

  const editStatusOptions = useMemo(() => {
    if (!editing) return FILTER_STATUS_OPTIONS
    const base = editStatusBaseRef.current ?? editing.status
    return getActionItemStatusSelectOptions(base)
  }, [editing?.id, editing?.status])

  const editScheduleDisabled = useMemo(() => {
    const status = watchedEditStatus ?? editing?.status
    return editCoreFieldsLocked || actionItemStatusRequiresEmptySchedule(status)
  }, [editCoreFieldsLocked, watchedEditStatus, editing?.status])

  const editScheduleRequired = useMemo(
    () => actionItemStatusRequiresSchedule(watchedEditStatus ?? editing?.status ?? 'pending_evaluation'),
    [watchedEditStatus, editing?.status],
  )

  const addScheduleDisabled = useMemo(
    () =>
      watchedAddRequirementLinkEnabled ||
      actionItemStatusRequiresEmptySchedule(watchedAddStatus ?? 'pending_evaluation'),
    [watchedAddRequirementLinkEnabled, watchedAddStatus],
  )

  const addScheduleRequired = useMemo(
    () =>
      !watchedAddRequirementLinkEnabled &&
      actionItemStatusRequiresSchedule(watchedAddStatus ?? 'pending_evaluation'),
    [watchedAddRequirementLinkEnabled, watchedAddStatus],
  )

  const periodFilterActive = Boolean(insightPeriodId)

  const periodTicketIdSet = useMemo(() => {
    if (!periodFilterActive || !selectedPeriod) return null
    return buildTicketIdSetFromRecords(filterRecordsForScope(feedbacks, selectedPeriod))
  }, [feedbacks, selectedPeriod, periodFilterActive])

  const feedbackByTicketId = useMemo(
    () => buildFeedbackIndexByTicketId(feedbacks),
    [feedbacks],
  )

  // ── 抽屉关联反馈补拉：洞察周期缓存没有的关联工单，打开抽屉时按工单号全量补拉 ──
  // 压降验证 / 关联问题 / 关联反馈分区与问题压降 tab 同口径（举措全量工单，不受页头周期窗口截断）
  const [backfillByTicketId, setBackfillByTicketId] = useState(() => new Map())
  const drawerItem = useMemo(
    () => (editing ? items.find((it) => it.id === editing.id) || editing : null),
    [editing, items],
  )
  const drawerFeedbackByTicketId = useMemo(
    () => mergeFeedbackIndexMaps(feedbackByTicketId, backfillByTicketId),
    [feedbackByTicketId, backfillByTicketId],
  )
  useEffect(() => {
    if (!editOpen || !drawerItem) return undefined
    const missing = collectMissingTicketIds(drawerFeedbackByTicketId, drawerItem.linkedTicketIds)
    if (!missing.length) return undefined
    let cancelled = false
    fetchFeedbackRecordsByTicketIds(missing, getApiStorageAdapter())
      .then((records) => {
        if (cancelled || !records.length) return
        setBackfillByTicketId((prev) => {
          let changed = false
          const next = new Map(prev)
          for (const record of records) {
            const ticketId = String(record?.ticketId ?? '').trim()
            if (!ticketId || prev.has(ticketId) || drawerFeedbackByTicketId.has(ticketId)) continue
            next.set(ticketId, record)
            changed = true
          }
          return changed ? next : prev
        })
      })
      .catch((err) => {
        if (!cancelled) console.warn('[actions] 关联反馈补拉失败，抽屉退回周期内数据', err)
      })
    return () => {
      cancelled = true
    }
  }, [editOpen, drawerItem, drawerFeedbackByTicketId])

  const {
    selected: selectedFeedback,
    setSelectedDirect,
    requestCloseDrawer,
    closeDrawer,
    onDrawerDirtyChange,
  } = useFeedbackDrawerSelection()

  const openFeedbackByTicketId = useCallback(
    (ticketId) => {
      // 优先补拉增强索引：抽屉里展示的窗口外工单也能直接打开
      const record = drawerFeedbackByTicketId.get(ticketId)
      if (!record) {
        message.warning('未在库中找到该工单，请稍后刷新或确认工单号')
        return
      }
      // 叠加语义：工单详情抽屉（zIndex 1010 > 举措抽屉 1000）盖在举措详情抽屉之上，
      // 关闭后举措抽屉仍可见，表单编辑状态保留（2026-11-04 修复：旧"替换"式关闭会让原抽屉消失）
      setSelectedDirect(record)
    },
    [drawerFeedbackByTicketId, setSelectedDirect],
  )

  // 举一反三详情抽屉（11-04 拍板：举措抽屉「已升级」点标题 = 叠加打开抽屉，不跳转 Tab）
  const [generalizationIssueId, setGeneralizationIssueId] = useState(null)
  const [generalizationDrawerOpen, setGeneralizationDrawerOpen] = useState(false)
  const openGeneralizationDrawer = useCallback((issueId) => {
    // 叠加语义：gen 详情抽屉 zIndex 1020 盖过举措抽屉（1000）与工单抽屉（1010），关闭后宿主仍在
    setGeneralizationIssueId(issueId)
    setGeneralizationDrawerOpen(true)
  }, [])

  const resolveLinkedTicketIds = useCallback(
    (/** @type {ActionItem} */ record) => {
      if (!periodFilterActive) return record.linkedTicketIds || []
      return linkedTicketIdsInPeriod(record.linkedTicketIds, periodTicketIdSet)
    },
    [periodFilterActive, periodTicketIdSet],
  )

  // 11-24：目录快照（productCatalogMeta.loadedAt 变化时重取——Feedbacks.jsx:591 同款先例）。
  // 传给 buildActionItemProductFilterOptions 做分析范围过滤（enabled || analysisPostUseRating）——
  // 云主机/云硬盘等范围外产品不再进复合搜索产品下拉（用户报告部署环境出现范围外产品）。
  const catalogProductsForFilters = useMemo(
    () => getCatalogProducts(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [feedbacks, productCatalogMeta?.loadedAt],
  )

  const productOptions = useMemo(
    () => buildActionItemProductFilterOptions(scopeItemsForFilters, buildProductNameByKeyMap(), catalogProductsForFilters),
    [scopeItemsForFilters, catalogProductsForFilters],
  )

  // 12-14 C0（拍板 #7）：添加举措弹窗产品下拉 = 两开关并集全量（enabled || analysisPostUseRating），
  // 脱离筛选器「范围外+列表实存」收窄口径——shared_bw 这类仅开用后即评的产品也能作为
  // 新建归属。口径与 ActionItemSelect/TicketTodoSelect 下拉同判据（「选得到的必然筛得到」）。
  const addFormProductOptions = useMemo(
    () =>
      getAnalysisEnabledProducts(catalogProductsForFilters).map((product) => ({
        value: product.key,
        label: product.name,
      })),
    [catalogProductsForFilters],
  )

  const productNameByKey = useMemo(() => {
    const map = buildProductNameByKeyMap()
    for (const option of productOptions) {
      if (option.value && option.label) map.set(option.value, option.label)
    }
    return map
  }, [productOptions])

  const handleFiltersChange = useCallback((next) => {
    setFilters(next)
    setPage(1)
  }, [])

  const handleClearFilters = useCallback(() => {
    setFilters(clearAllActionItemFilters())
    setPage(1)
  }, [])

  const tableFilters = useMemo(() => actionItemFiltersToListQuery(filters), [filters])

  const listQuery = useMemo(
    () => ({
      ...tableFilters,
      // 投诉/咨询档为合并视图：含留观升级（observation）来源的举措；用后即评档保持纯净
      sources: actionSource === 'ticket' ? ['ticket', 'observation'] : [actionSource],
      firstProposedFrom: dateRange?.[0]?.format('YYYY-MM-DD'),
      firstProposedTo: dateRange?.[1]?.format('YYYY-MM-DD'),
      insightPeriodId: insightPeriodId || undefined,
    }),
    [tableFilters, actionSource, dateRange, insightPeriodId],
  )

  /** 页头周期/首次提出时间范围，不含表格区筛选 */
  const baseScopeQuery = useMemo(
    () => ({
      sources: actionSource === 'ticket' ? ['ticket', 'observation'] : [actionSource],
      firstProposedFrom: dateRange?.[0]?.format('YYYY-MM-DD'),
      firstProposedTo: dateRange?.[1]?.format('YYYY-MM-DD'),
      insightPeriodId: insightPeriodId || undefined,
    }),
    [actionSource, dateRange, insightPeriodId],
  )

  useEffect(() => {
    let cancelled = false
    listActionItems({ ...baseScopeQuery, limit: 500, offset: 0 })
      .then((result) => {
        if (!cancelled) setScopeItemsForFilters(result.items)
      })
      .catch(() => {
        if (!cancelled) setScopeItemsForFilters([])
      })
    return () => {
      cancelled = true
    }
  }, [baseScopeQuery])

  const problemTypeOptions = useMemo(
    () => buildActionItemProblemTypeFilterOptions(scopeItemsForFilters, feedbackByTicketId),
    [scopeItemsForFilters, feedbackByTicketId],
  )

  const journeyL1Options = useMemo(
    () => buildActionItemJourneyL1FilterOptions(scopeItemsForFilters, feedbackByTicketId),
    [scopeItemsForFilters, feedbackByTicketId],
  )

  const loadStats = useCallback(async () => {
    try {
      const data = await getActionItemStats(baseScopeQuery)
      const counts = { ...createEmptyActionItemStatusCounts(), ...(data.counts || {}) }
      setStats(counts)

      let byProduct = Array.isArray(data.byProduct) ? data.byProduct : []
      const total = ACTION_ITEM_STATUSES.reduce((sum, status) => sum + (counts[status] ?? 0), 0)
      // 前端兜底聚合（服务端 byProduct 缺失/缺 linkedFeedbackCounts 时）：口径与服务端一致——
      // 关联反馈数 = 本周期工单数 + 回访/溯源条数（12-21 跨档关联同步），回访/溯源条数按范围举措 ID 批量查。
      const aggregateFallback = async () => {
        const result = await listActionItems({ ...baseScopeQuery, limit: 500, offset: 0 })
        const scopedItems = result.items || []
        let postUseLinkedCountByActionId = null
        try {
          const sources = await listPostUseActionSourcesBatch(scopedItems.map((item) => item.id))
          postUseLinkedCountByActionId = new Map(
            Object.entries(sources || {}).map(([actionId, src]) => [
              actionId,
              (src?.traces?.length || 0) + (src?.visits?.length || 0),
            ]),
          )
        } catch {
          // 回访/溯源条数拉取失败：兜底聚合退回仅工单口径，不阻塞汇总图
        }
        return {
          rows: aggregateActionItemsByProductStatus(scopedItems, {
            periodTicketIdSet: periodTicketIdSet,
            productNameByKey,
            postUseLinkedCountByActionId,
          }),
        }
      }
      if (!byProduct.length && total > 0) {
        byProduct = (await aggregateFallback()).rows
      } else if (byProduct.some((row) => !row.linkedFeedbackCounts)) {
        const { rows: enriched } = await aggregateFallback()
        const enrichedByKey = new Map(enriched.map((row) => [row.productKey, row]))
        byProduct = byProduct.map((row) => {
          const full = enrichedByKey.get(row.productKey)
          if (!full?.linkedFeedbackCounts) return row
          return {
            ...row,
            linkedFeedbackCounts: full.linkedFeedbackCounts,
            linkedFeedbackTotal: full.linkedFeedbackTotal,
          }
        })
      }
      setStatsByProduct(byProduct)
      // 影响产品选项口径 = 范围实存：与 stats 同源（baseScopeQuery 范围），选得到的必然筛得到
      setImpactedProductOptions(
        (data.impactedProductNames || []).map((name) => ({ label: name, value: name })),
      )
    } catch (err) {
      console.warn('[Actions] 加载统计失败:', err)
      message.warning(err instanceof Error ? err.message : '加载统计失败')
    }
  }, [baseScopeQuery, periodTicketIdSet, productNameByKey])

  const loadItems = useCallback(async () => {
    setLoading(true)
    try {
      const result = await listActionItems({
        ...listQuery,
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      })
      setItems(result.items)
      setTotal(result.total)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载举措列表失败')
    } finally {
      setLoading(false)
    }
  }, [listQuery, page])

  useEffect(() => {
    loadStats()
  }, [loadStats])

  useEffect(() => {
    loadItems()
  }, [loadItems])

  // 12-21 跨档关联同步：当前页举措 ID 一次查完回访/溯源关联（每页固定 1 个请求，不逐行请求）。
  // 与列表请求解耦：列表先渲染，批量数据到达后「影响产品」「关联反馈」两列自动补上；
  // 失败降级为空对象（关联反馈列按纯工单显示），不阻塞列表。
  useEffect(() => {
    const ids = items.map((item) => item.id).filter(Boolean)
    if (!ids.length) {
      setPostUseSourcesByActionId({})
      return undefined
    }
    let cancelled = false
    setPostUseSourcesByActionId(null)
    listPostUseActionSourcesBatch(ids)
      .then((byActionId) => {
        if (!cancelled) setPostUseSourcesByActionId(byActionId || {})
      })
      .catch(() => {
        if (!cancelled) setPostUseSourcesByActionId({})
      })
    return () => {
      cancelled = true
    }
  }, [items])

  useEffect(() => {
    let cancelled = false
    // 当前来源全部（allTotal）与所有来源全部（allSourcesTotal，去掉 sources 过滤）双计数
    listActionItems({ ...baseScopeQuery, limit: 1, offset: 0 })
      .then((result) => {
        if (!cancelled) setAllTotal(result.total)
      })
      .catch(() => {
        if (!cancelled) setAllTotal(0)
      })
    const { sources: _drop, ...scopeWithoutSource } = baseScopeQuery
    listActionItems({ ...scopeWithoutSource, limit: 1, offset: 0 })
      .then((result) => {
        if (!cancelled) setAllSourcesTotal(result.total)
      })
      .catch(() => {
        if (!cancelled) setAllSourcesTotal(0)
      })
    return () => {
      cancelled = true
    }
  }, [baseScopeQuery])

  const handleExport = async (scope) => {
    const filtered = scope === 'filtered'
    // 11-24 拍板：'all' = 当前来源全部（档位过滤保留）；'all_sources' = 所有来源全部（去掉 sources 过滤）
    const query = filtered ? listQuery : baseScopeQuery
    const allSourcesQuery = {
      ...baseScopeQuery,
      sources: undefined,
    }
    const effectiveQuery = scope === 'all_sources' ? allSourcesQuery : query
    const count = filtered ? total : scope === 'all_sources' ? allSourcesTotal : allTotal
    if (!count) {
      message.warning('当前范围无可导出举措')
      return
    }

    setExporting(true)
    try {
      const statsData = await getActionItemStats(effectiveQuery)
      const { exported, degradedImpactedCount } = await exportActionItemsWithQuery({
        query: effectiveQuery,
        statsByProduct: statsData.byProduct?.length ? statsData.byProduct : undefined,
        periodTicketIdSet: periodTicketIdSet,
        feedbackByTicketId,
        productNameByKey,
        scopeLabel: filtered ? '当前筛选' : scope === 'all_sources' ? '所有来源全部' : '当前来源全部',
        periodLabel: selectedPeriod?.label,
        // 所有来源全部：按来源档分 sheet（每档自带 统计+清单，11-24 拍板）
        bySource: scope === 'all_sources',
      })
      message.success(`已导出 ${exported} 条举措（${scope === 'all_sources' ? '按来源分表' : '分产品统计 + 举措清单'}）`)
      // 修正⑤（12-14 拍板「逐条拉 + 如实降级」）：post_use 影响产品取数失败行如实提示，禁静默
      if (degradedImpactedCount > 0) {
        message.warning(
          `${degradedImpactedCount} 条用后即评举措的「影响产品」因接口失败降级为 —，请对照页面悬停核对`,
        )
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const handleRefreshList = async () => {
    setListRefreshing(true)
    try {
      await Promise.all([loadItems(), loadStats()])
      message.success('已刷新')
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载失败')
    } finally {
      setListRefreshing(false)
    }
  }

  const parseScheduleForPicker = (value) => {
    const normalized = normalizeActionSchedule(value)
    if (!normalized) return null
    const parsed = dayjs(normalized, 'YYYY-MM-DD', true)
    return parsed.isValid() ? parsed : null
  }

  const syncEditModalBaseline = (record) => {
    editStatusBaseRef.current = record.status
    const scheduleAt = parseScheduleForPicker(record.scheduleAt)
    editScheduleAtBaseRef.current = record.status === 'in_progress' ? scheduleAt : null
    return scheduleAt
  }

  const openEdit = (record) => {
    if (editOpen && editing?.id === record.id) return
    if (editOpen && isEditFormDirty()) {
      confirmDiscardActionItemDrawerEdits(() => openEditDirect(record))
      return
    }
    openEditDirect(record)
  }

  const openEditDirect = (record) => {
    setEditing(record)
    baseRevisionRef.current = getActionItemRevision(record)
    setEditStale(false)
    setConflictOpen(false)
    const requirementLinked = record.requirementLinkMode || hasRequirementTicketLinks(record)
    const scheduleAt = syncEditModalBaseline(record)
    editForm.setFieldsValue({
      content: record.content,
      detail: record.detail || '',
      status: record.status,
      scheduleAt,
      requirementLinkEnabled: requirementLinked,
      requirementTicketIds: toRequirementTicketFormList(record.linkedRequirementTicketIds),
    })
    setEditOpen(true)
  }

  const closeEditDrawer = () => {
    setEditOpen(false)
    setEditing(null)
    setEditStale(false)
    setConflictOpen(false)
  }

  const isEditFormDirty = () => {
    if (!editing || !canEditAction || isActionItemLocked(editing.status)) return false
    const values = editForm.getFieldsValue(true)
    const requirementLinked = Boolean(values.requirementLinkEnabled)
    const baselineLinked =
      editing.requirementLinkMode || hasRequirementTicketLinks(editing)
    if (requirementLinked !== baselineLinked) return true
    const detail = String(values.detail ?? '').trim()
    if (detail !== String(editing.detail || '').trim()) return true
    const baselineIds = (editing.linkedRequirementTicketIds || []).join('\n')
    const currentIds = normalizeRequirementTicketIdsFromForm(values.requirementTicketIds).join(
      '\n',
    )
    if (currentIds !== baselineIds) return true
    if (requirementLinked) return false
    if (String(values.content ?? '').trim() !== String(editing.content || '').trim()) return true
    if ((values.status || '') !== (editing.status || '')) return true
    const scheduleText = values.scheduleAt
      ? dayjs(values.scheduleAt).format('YYYY-MM-DD')
      : ''
    if (scheduleText !== String(editing.scheduleAt || '').trim()) return true
    return false
  }

  const requestCloseEditDrawer = () => {
    if (!isEditFormDirty()) {
      closeEditDrawer()
      return
    }
    confirmDiscardActionItemDrawerEdits(closeEditDrawer)
  }

  const handleEditRequirementLinkModeChange = (enabled) => {
    if (enabled || !editing) return
    editForm.setFieldsValue({
      status: editing.status,
      scheduleAt: syncEditModalBaseline(editing),
    })
  }

  useEffect(() => {
    if (!editOpen || !editing?.id) return
    const latest = items.find((item) => item.id === editing.id)
    if (!latest) return
    const staleLevel = shouldShowRemoteRecordStale(latest, baseRevisionRef.current, {
      userId: user?.id,
      retagActive: retagSession.active,
      importActive: importSession.active,
      reprocessingActive: reprocessing,
      sharedBackgroundTasks,
    })
    if (!staleLevel) {
      baseRevisionRef.current = getActionItemRevision(latest)
      setEditStale(false)
      return
    }
    setEditStale(staleLevel)
  }, [
    editOpen,
    editing?.id,
    items,
    user?.id,
    retagSession.active,
    importSession.active,
    reprocessing,
    sharedBackgroundTasks,
  ])

  const handleEditStatusChange = (status) => {
    if (actionItemStatusRequiresEmptySchedule(status)) {
      editForm.setFieldsValue({ scheduleAt: null })
    }
    if (actionItemStatusRequiresSchedule(status)) {
      if (
        editStatusBaseRef.current === 'in_progress' &&
        editScheduleAtBaseRef.current != null
      ) {
        editForm.setFieldsValue({ scheduleAt: editScheduleAtBaseRef.current })
      }
      editForm.validateFields(['scheduleAt']).catch(() => {})
    }
  }

  const buildEditPatch = (values) => {
    const detail = String(values.detail ?? '').trim()
    const requirementLinkEnabled = Boolean(values.requirementLinkEnabled)
    const linkedRequirementTicketIds = requirementLinkEnabled
      ? normalizeRequirementTicketIdsFromForm(values.requirementTicketIds)
      : []

    if (requirementLinkEnabled) {
      return {
        detail,
        linkedRequirementTicketIds,
      }
    }

    const scheduleAt = values.scheduleAt
      ? dayjs(values.scheduleAt).format('YYYY-MM-DD')
      : ''
    const status = values.status
    if (actionItemStatusRequiresEmptySchedule(status)) {
      return {
        content: values.content.trim(),
        detail,
        status,
        scheduleAt: '',
        linkedRequirementTicketIds,
      }
    }
    return {
      content: values.content.trim(),
      detail,
      status,
      scheduleAt,
      linkedRequirementTicketIds,
    }
  }

  const applyEditFormFromItem = (item) => {
    const requirementLinked = item.requirementLinkMode || hasRequirementTicketLinks(item)
    editForm.setFieldsValue({
      content: item.content,
      detail: item.detail || '',
      status: item.status,
      scheduleAt: syncEditModalBaseline(item),
      requirementLinkEnabled: requirementLinked,
      requirementTicketIds: toRequirementTicketFormList(item.linkedRequirementTicketIds),
    })
    baseRevisionRef.current = getActionItemRevision(item)
    setEditStale(false)
    setEditing(item)
  }

  const finalizeEditSave = async (patch, saveOptions = {}) => {
    if (!editing) return
    const updated = await updateActionItem(editing.id, patch, {
      expectedRevision: saveOptions.expectedRevision ?? baseRevisionRef.current,
      skipConflictCheck: saveOptions.skipConflictCheck,
    })
    const synced = await syncLinkedTicketCopies(updated, feedbacks, updateFeedback)
    message.success(synced > 0 ? `已保存，并同步 ${synced} 条关联反馈` : '已保存')
    closeEditDrawer()
    loadItems()
    loadStats()
  }

  const handleEditSave = async (saveOptions = {}) => {
    if (!editing) return
    const values = await editForm.validateFields()
    if (values.requirementLinkEnabled) {
      const ticketIds = normalizeRequirementTicketIdsFromForm(values.requirementTicketIds)
      if (!ticketIds.length) {
        message.warning('关联需求工单时请填写至少一个工单号')
        return
      }
    }
    setSaving(true)
    try {
      await finalizeEditSave(buildEditPatch(values), saveOptions)
    } catch (err) {
      const conflict = toActionItemConflictError(err)
      if (conflict) {
        setConflictDraft(buildEditPatch(values))
        setConflictServerItem(conflict.current)
        setConflictRevision(conflict.currentRevision)
        setConflictOpen(true)
        return
      }
      message.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleReloadLatestAfterConflict = () => {
    const latest =
      conflictServerItem || items.find((item) => item.id === editing?.id) || null
    if (!latest) {
      setConflictOpen(false)
      return
    }
    applyEditFormFromItem(latest)
    setConflictOpen(false)
    message.info('已加载服务器最新内容')
  }

  const handleForceSaveAfterConflict = async () => {
    if (!editing) return
    setForceSaving(true)
    try {
      const values = await editForm.validateFields()
      await finalizeEditSave(buildEditPatch(values), { expectedRevision: conflictRevision })
    } catch (err) {
      const again = toActionItemConflictError(err)
      if (again) {
        setConflictServerItem(again.current)
        setConflictRevision(again.currentRevision)
        message.warning('服务器版本再次变化，请重新加载后再试')
        return
      }
      message.error(err instanceof Error ? err.message : '覆盖保存失败')
    } finally {
      setForceSaving(false)
    }
  }

  const handleReloadStaleEdit = () => {
    const latest = items.find((item) => item.id === editing?.id)
    if (!latest) return
    applyEditFormFromItem(latest)
    message.info('已同步列表中的最新内容')
  }

  const openAdd = () => {
    addForm.resetFields()
    addForm.setFieldsValue({
      // 来源默认跟随当前档（11-24 拍板：确定后按所选档落库，不再统一进投诉/咨询）
      source: actionSource,
      status: 'pending_evaluation',
      requirementLinkEnabled: false,
      requirementTicketIds: [''],
    })
    setAddOpen(true)
  }

  const handleAddSave = async () => {
    const values = await addForm.validateFields()
    const productKey = values.productKey?.trim() || ''
    const productName =
      productOptions.find((option) => option.value === productKey)?.label?.trim() || ''
    const requirementLinkEnabled = Boolean(values.requirementLinkEnabled)
    const linkedRequirementTicketIds = requirementLinkEnabled
      ? normalizeRequirementTicketIdsFromForm(values.requirementTicketIds)
      : []
    if (requirementLinkEnabled && !linkedRequirementTicketIds.length) {
      message.warning('关联需求工单时请填写至少一个工单号')
      return
    }
    const scheduleAt =
      requirementLinkEnabled || !values.scheduleAt
        ? ''
        : dayjs(values.scheduleAt).format('YYYY-MM-DD')
    const status = requirementLinkEnabled
      ? 'pending_evaluation'
      : values.status ?? 'pending_evaluation'

    setAdding(true)
    try {
      await createActionItem({
        content: values.content.trim(),
        detail: values.detail?.trim() || '',
        productKey,
        productName,
        painPointSnapshot: values.painPointSnapshot?.trim() || '',
        problemTypeSnapshot: values.problemTypeSnapshot?.trim() || '',
        scheduleAt,
        status,
        // 来源按表单选择落档（11-24 拍板；旧版仅 API巡检档隐式传 source，其余全落投诉/咨询）
        source: values.source === 'post_use' || values.source === 'api_patrol' ? values.source : 'ticket',
        linkedTicketIds: [],
        linkedRequirementTicketIds,
        linkedDataSources: [],
        firstProposedAt: localDateToday(),
      })
      message.success('已添加举措')
      setAddOpen(false)
      setPage(1)
      loadItems()
      loadStats()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '添加失败')
    } finally {
      setAdding(false)
    }
  }

  const handleImportFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    try {
      const buffer = await file.arrayBuffer()
      const productNameToKey = buildProductNameToKeyMap(
        listProducts(feedbacks).map((p) => ({ name: p.name, key: p.key })),
      )
      const preview = parseActionItemImportWorkbook(buffer, {
        productNameToKey,
        firstProposedAt: localDateToday(),
      })
      if (!preview.rows.length && preview.errors.length) {
        message.error(preview.errors[0]?.error || '导入文件无效')
        return
      }
      if (!preview.rows.length) {
        message.warning('未解析到有效举措行')
        return
      }
      // upsert 分流（11-25 拍板）：与既有举措按「归一内容+产品」比对，
      // 命中 → 更新（标 matchId），未命中 → 新增。比对失败时退化为全新增（尽力而为）。
      let upsertIndex = null
      let upsertKeyOf = null
      try {
        const existing = await listActionItems({ limit: 500, offset: 0 })
        const built = buildActionItemUpsertIndex(existing.items || [])
        upsertIndex = built.index
        upsertKeyOf = built.keyOf
      } catch {
        upsertIndex = null
      }
      let createCount = 0
      let updateCount = 0
      const matchWarnings = []
      for (const row of preview.rows) {
        const hit = upsertIndex?.get(upsertKeyOf?.(row) ?? '')
        if (hit) {
          row._matchId = hit.id
          updateCount += 1
          if (hit.duplicates > 0) {
            const brief = String(row.content || '').slice(0, 16)
            matchWarnings.push(`「${brief}…」库中已有 ${hit.duplicates + 1} 条同内容举措，本次更新最近一条，其余 ${hit.duplicates} 条请在页面手动清理`)
          }
        } else {
          createCount += 1
        }
      }
      preview.upsert = { createCount, updateCount }
      setImportBatchFailures([])
      setImportPreview(preview)
      setImportOpen(true)
      if (matchWarnings.length) {
        message.warning(matchWarnings.slice(0, 3).join('；'))
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '读取文件失败')
    }
  }

  const handleImportConfirm = async () => {
    if (!importPreview?.rows.length) return
    setImporting(true)
    try {
      // 分流提交（11-25 拍板）：_matchId 行走 PATCH（非空字段才覆盖），其余走批量新增。
      // 更新失败不阻断新增——失败行进 batchFailures 明细（Excel 行号 + 原因）。
      const createRows = []
      /** @type {{ id: string; patch: Partial<import('../domain/actionItem.js').ActionItem>; excelRow: number; content: string }[]} */
      const updateRows = []
      for (const { _excelRow, _matchId, ...item } of importPreview.rows) {
        if (_matchId) updateRows.push({ id: _matchId, patch: item, excelRow: _excelRow ?? 0, content: String(item.content || '') })
        else createRows.push(item)
      }

      let createdCount = 0
      /** @type {{ row: number; error: string }[]} */
      const batchFailures = []

      if (createRows.length) {
        const result = await createActionItemsBatch(createRows)
        createdCount = result.items.length
        // 失败明细（11-25 拍板）：批次 index → Excel 行号映射 + 举措摘要
        const excelRowByIndex = new Map(
          importPreview.rows
            .filter((r) => !r._matchId)
            .map((r, i) => [i, r]),
        )
        for (const e of result.errors || []) {
          const src = excelRowByIndex.get(e.index)
          const summary = String(src?.content || '').trim()
          const brief = summary.length > 24 ? `${summary.slice(0, 24)}…` : summary || '（无内容）'
          batchFailures.push({ row: src?._excelRow ?? 0, error: `「${brief}」${e.error}` })
        }
      }

      let updatedCount = 0
      for (const row of updateRows) {
        try {
          // 非空才覆盖（11-25 拍板）：空单元格 = 保留库内现值；状态/排期为空不动（不套创建派生逻辑）
          const patch = /** @type {Partial<import('../domain/actionItem.js').ActionItem>} */ ({})
          for (const key of ['content', 'detail', 'scheduleAt', 'status', 'source', 'painPointSnapshot', 'problemTypeSnapshot', 'linkedTicketIds', 'linkedRequirementTicketIds', 'linkedDataSources', 'productName', 'productKey']) {
            const value = row.patch[key]
            if (Array.isArray(value) ? value.length > 0 : String(value ?? '').trim() !== '') {
              patch[key] = value
            }
          }
          if (Object.keys(patch).length) {
            await updateActionItem(row.id, patch)
            updatedCount += 1
          }
        } catch (err) {
          const brief = row.content.length > 24 ? `${row.content.slice(0, 24)}…` : row.content
          const reason = err instanceof Error ? err.message : '更新失败'
          batchFailures.push({ row: row.excelRow, error: `「${brief}」更新失败：${reason}` })
        }
      }

      if (batchFailures.length) {
        setImportBatchFailures(batchFailures)
        message.warning(`新增 ${createdCount} 条、更新 ${updatedCount} 条，${batchFailures.length} 条失败——明细见下方列表，修正文件后可重新导入`)
      } else {
        message.success(`已导入：新增 ${createdCount} 条，更新 ${updatedCount} 条举措`)
        setImportOpen(false)
        setImportPreview(null)
        setImportBatchFailures([])
      }
      setPage(1)
      loadItems()
      loadStats()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '导入失败')
    } finally {
      setImporting(false)
    }
  }

  const handleDelete = async (record) => {
    setDeletingId(record.id)
    try {
      await deleteActionItem(record.id)
      message.success('已删除举措')
      loadItems()
      loadStats()
    } catch (err) {
      const e = /** @type {Error & { status?: number; code?: string }} */ (err)
      if (e.status === 403) {
        message.error('仅管理员可删除举措')
      } else {
        message.error(e instanceof Error ? e.message : '删除失败')
      }
    } finally {
      setDeletingId(null)
    }
  }

  const columns = [
    {
      // 12-14 拍板：影响产品列上线后与归属列形成「落地对象 vs 实际影响」对照，归属列更名（原「产品名称」）
      title: '产品（落地对象）',
      dataIndex: 'productName',
      width: 130,
      fixed: 'left',
      render: (_, record) => resolveActionItemProductDisplayName(record, productNameByKey) || '—',
    },
    {
      title: '问题',
      dataIndex: 'painPointSnapshot',
      ellipsis: true,
      fixed: 'left',
      render: (text) => <CopyableEllipsisCell text={text} />,
    },
    {
      title: '举措',
      dataIndex: 'content',
      ellipsis: true,
      width: 200,
      render: (text, record) => (
        <span className="inline-flex items-center gap-1.5">
          <CopyableEllipsisCell text={text} textClassName="group-hover:text-brand-600" />
          {record.source === 'observation' ? (
            <Tooltip title="由留观问题升级而来，证据见详情抽屉">
              <Tag color="cyan" className="!m-0 shrink-0">
                留观
              </Tag>
            </Tooltip>
          ) : null}
        </span>
      ),
    },
    {
      // 12-14 需求2：影响产品 = 关联反馈实际覆盖产品（与归属列「落地对象」形成对照）。
      // 取数走 resolveLinkedTicketIds 同 resolver（修正①）+ 11-07 双读；api_patrol 恒 —。
      title: <ColumnTitleWithHint title="影响产品" hint={IMPACTED_PRODUCTS_HEADER_HINTS[actionSource]} />,
      key: 'impactedProducts',
      width: 96,
      ellipsis: true,
      render: (_, record) => (
        <div onClick={(event) => event.stopPropagation()}>
          <ImpactedProductsCell
            record={record}
            source={actionSource}
            linkedTicketIds={resolveLinkedTicketIds(record)}
            feedbackByTicketId={feedbackByTicketId}
            postUseSources={postUseSourcesByActionId == null ? null : postUseSourcesByActionId[record.id]}
          />
        </div>
      ),
    },
    {
      title: (
        <ColumnTitleWithHint
          title="关联反馈"
          hint={LINKED_FEEDBACK_HEADER_HINTS[actionSource]}
          extra={
            periodFilterActive ? (
              <Typography.Text type="secondary" className="text-[10px] font-normal">
                (本周期)
              </Typography.Text>
            ) : null
          }
        />
      ),
      key: 'linkedTickets',
      width: 100,
      render: (_, record) => (
        <div onClick={(event) => event.stopPropagation()}>
          {actionSource === 'api_patrol' ? (
            // API巡检举措暂无关联工单列数据（巡检组闭环在溯源页抽屉维护）
            <Typography.Text type="secondary">—</Typography.Text>
          ) : (
            // 12-21 口径统一：各非巡检档同构——本周期工单数 + 回访/溯源条数（用后即评档被投诉工单
            // 关联后同样在此显示，不再只报回访/溯源）
            <LinkedTicketsCell
              ticketIds={resolveLinkedTicketIds(record)}
              feedbackByTicketId={feedbackByTicketId}
              onOpenTicket={openFeedbackByTicketId}
              postUseSources={postUseSourcesByActionId == null ? null : postUseSourcesByActionId[record.id] || { traces: [], visits: [] }}
            />
          )}
        </div>
      ),
    },
    {
      title: (
        <ColumnTitleWithHint title="需求工单" hint={REQUIREMENT_TICKET_HEADER_HINT} />
      ),
      key: 'linkedRequirementTickets',
      width: 140,
      render: (_, record) => (
        <div onClick={(event) => event.stopPropagation()}>
          <RequirementTicketsCell
            ticketIds={record.linkedRequirementTicketIds}
            requirementTickets={record.requirementTickets}
          />
        </div>
      ),
    },
    {
      title: <ColumnTitleWithHint title="排期时间" hint={SCHEDULE_AT_HEADER_HINT} />,
      key: 'scheduleAt',
      width: 110,
      render: (_, record) => {
        const linked = Boolean(record.requirementLinkMode)
        const scheduleText = linked
          ? record.derivedScheduleAt?.trim() || '—'
          : record.scheduleAt?.trim() || '—'
        const warningActive = linked
          ? Boolean(record.derivedScheduleAt)
          : record.status === 'in_progress'
        const warningLevel = linked ? record.derivedWarningLevel : record.warningLevel
        return (
          <Space size={4}>
            <span className={warningActive ? scheduleWarningClass(warningLevel) : undefined}>
              {scheduleText}
            </span>
            {!linked && record.scheduleChanged ? (
              <Tag color="orange" className="!m-0 !text-[10px]">
                变更
              </Tag>
            ) : null}
          </Space>
        )
      },
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 80,
      render: (status, record) => {
        if (record.requirementLinkMode) {
          if (!record.derivedStatus) {
            return (
              <Tag color="warning" className="!m-0">
                待同步
              </Tag>
            )
          }
          return <ActionItemStatusTag status={record.derivedStatus} />
        }
        return <ActionItemStatusTag status={status} />
      },
    },
    {
      title: '首次提出时间',
      dataIndex: 'firstProposedAt',
      width: 110,
      render: (text, record) => (
        <span
          className={
            record.status === 'pending_evaluation' ? scheduleWarningClass(record.warningLevel) : undefined
          }
        >
          {text || '—'}
        </span>
      ),
    },
    {
      title: '最近更新',
      key: 'updated',
      width: 160,
      render: (_, record) => (
        <div className="truncate">
          <Typography.Text className="text-xs">
            {formatActionItemUpdatedAtDisplay(record)}
          </Typography.Text>
          <Typography.Text type="secondary" className="block text-xs">
            {formatActionItemUpdatedByDisplay(record) || '—'}
          </Typography.Text>
        </div>
      ),
    },
    {
      title: '操作',
      key: 'actions',
      width: 96,
      fixed: 'right',
      render: (_, record) => {
        const locked = isActionItemLocked(record.status)
        // 2026-11-25 拍板：删除限制放开，全部举措可删；关联数用于二次确认文案。
        // 判据与「关联反馈」展示列同源（无周期过滤时同为 linkedTicketIds）。
        const linkedFeedbackCount = countActionItemLinkedFeedbackTickets(record)
        const deleteConfirmDescription = linkedFeedbackCount
          ? `删除后无法恢复，并将解除 ${linkedFeedbackCount} 条反馈工单的关联。`
          : '删除后无法恢复。'
        return (
          <Space size={4} onClick={(event) => event.stopPropagation()}>
            <Tooltip title={locked ? '查看详情（已结束，不可编辑）' : '查看 / 编辑举措'}>
              <Button
                type="link"
                size="small"
                icon={<EditOutlined />}
                className="!px-0"
                onClick={() => openEdit(record)}
              />
            </Tooltip>
            {isAdmin ? (
              <Popconfirm
                title="确定删除该举措？"
                description={deleteConfirmDescription}
                okText="删除"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={() => handleDelete(record)}
              >
                <Tooltip title="删除举措">
                  <Button
                    type="link"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    className="!px-0"
                    loading={deletingId === record.id}
                  />
                </Tooltip>
              </Popconfirm>
            ) : null}
          </Space>
        )
      },
    },
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        desc="集中查看确立的举措及完成进展，支持更新状态、修改排期，及临期预警。点击行可打开举措详情。"
        hint={ACTIONS_PAGE_SUBTITLE_HINT}
        action={
          <Space wrap>
            <PermissionGate permission="editRecord">
              <Button icon={<PlusOutlined />} onClick={openAdd}>
                添加
              </Button>
              <Button icon={<DownloadOutlined />} onClick={() => importInputRef.current?.click()}>
                导入
              </Button>
              <Button type="link" className="!px-1" onClick={downloadActionItemImportTemplate}>
                下载模板
              </Button>
              <input
                ref={importInputRef}
                type="file"
                accept=".xlsx,.xls"
                className="hidden"
                onChange={handleImportFile}
              />
            </PermissionGate>
            <Dropdown
            menu={{
              items: [
                {
                  key: 'all',
                  label: `当前来源全部（${allTotal} 条）`,
                  disabled: allTotal === 0,
                },
                {
                  key: 'all_sources',
                  label: `所有来源全部（${allSourcesTotal} 条，按来源分表）`,
                  disabled: allSourcesTotal === 0,
                },
                {
                  key: 'filtered',
                  label: `当前筛选范围（${total} 条）`,
                  disabled: total === 0,
                },
              ],
              onClick: ({ key }) => handleExport(/** @type {'all' | 'filtered' | 'all_sources'} */ (key)),
            }}
          >
            <Button loading={exporting} icon={<UploadOutlined />}>
              导出
            </Button>
          </Dropdown>
          </Space>
        }
      />

      <Segmented
        value={actionSource}
        onChange={(value) => {
          setActionSource(/** @type {'ticket' | 'post_use' | 'api_patrol'} */ (value))
          // 切档清空复合筛选（12-15 拍板）：周期筛选/时间范围属页头范围维度，保留
          setFilters(clearAllActionItemFilters())
          setPage(1)
        }}
        options={ACTION_SOURCE_SEGMENTS}
      />

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-800">周期筛选</span>
          <InsightPeriodPicker
            compact
            showHint={periodFilterActive}
            allowEmpty
            value={insightPeriodId}
            onChange={(id, period) => {
              setInsightPeriodId(id)
              setSelectedPeriod(period)
              setPage(1)
            }}
          />
          {!periodFilterActive ? (
            <Typography.Text type="secondary" className="text-xs">
              当前显示全部举措（不限周期）
            </Typography.Text>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-ink-800">首次提出时间</span>
          <DatePicker.RangePicker
            size="small"
            placeholder={['起', '止']}
            value={dateRange}
            onChange={(v) => {
              setDateRange(v)
              setPage(1)
            }}
          />
        </div>
      </div>

      <div className="page-card-sm overflow-visible">
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {ACTION_ITEM_STATUSES.map((status) => (
              <div
                key={status}
                className="inline-flex min-w-[5.5rem] items-baseline gap-1.5 rounded-md border border-ink-100 bg-ink-50/60 px-2.5 py-1"
              >
                <span className="text-xs text-ink-500">{ACTION_ITEM_STATUS_LABELS[status]}</span>
                <span className="text-base font-semibold tabular-nums text-ink-900">
                  {stats[status] ?? 0}
                </span>
              </div>
            ))}
            <div className="inline-flex min-w-[5.5rem] items-baseline gap-1.5 rounded-md border border-ink-100 bg-ink-50/60 px-2.5 py-1">
              <span className="text-xs text-ink-500">完成率</span>
              <span className="text-base font-semibold tabular-nums text-ink-900">
                {formatSharePercent(computeActionItemCompletionRate(stats))}
              </span>
            </div>
          </div>

          <div>
            <Typography.Text type="secondary" className="mb-2 block text-xs">
              分产品 · 分状态 · 完成率
            </Typography.Text>
            <ActionItemProductStatusChart data={statsByProduct} rateLabel="完成率" />
          </div>
        </div>
      </div>

      <div
        ref={stickyChromeRef}
        className="page-section-sm page-sticky-chrome flex w-full flex-wrap items-start gap-2"
      >
        <ActionItemCompositeFilter
          className="min-w-0 flex-1"
          filters={filters}
          onFiltersChange={handleFiltersChange}
          onClearFilters={handleClearFilters}
          options={{
            productOptions,
            statusOptions: FILTER_STATUS_OPTIONS,
            problemTypeOptions,
            journeyL1Options,
            impactedProductOptions,
            productNameByKey,
          }}
        />
        <Button
          icon={<ReloadOutlined />}
          loading={listRefreshing}
          onClick={() => void handleRefreshList()}
        >
          刷新
        </Button>
      </div>

      <div className="page-card-sm page-section-sm">
        <Table
          rowKey="id"
          size="small"
          loading={loading}
          columns={columns}
          dataSource={items}
          sticky={{ offsetHeader: stickyChromeHeight }}
          scroll={{ x: 1100 }}
          onRow={(record) => ({
            onClick: () => openEdit(record),
            className: 'group cursor-pointer',
          })}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            showTotal: paginationShowTotal,
            onChange: (p) => setPage(p),
          }}
        />
      </div>

      <Modal
        title="添加举措"
        open={addOpen}
        centered
        onCancel={() => setAddOpen(false)}
        onOk={handleAddSave}
        confirmLoading={adding}
        destroyOnClose
        classNames={ACTION_FORM_MODAL_CLASS_NAMES}
        styles={ACTION_FORM_MODAL_STYLES}
      >
        <Typography.Paragraph type="secondary" className="!mb-3 !text-xs">
          来源决定举措归属的档位，默认跟随当前档；问题、问题类型、关联反馈、需求工单均可留空，首次提出时间记为今天。后续在工单详情中首次关联该举措时，空字段将从该工单的「需求痛点」「问题类型」及来源自动补齐。
        </Typography.Paragraph>
        <Form form={addForm} layout="vertical">
          <Form.Item name="source" label="来源" rules={[{ required: true, message: '请选择来源' }]}>
            <Select placeholder="选择举措归属档位" options={ACTION_SOURCE_SELECT_OPTIONS} />
          </Form.Item>
          <Form.Item name="productKey" label="产品">
            <Select allowClear placeholder="可选" options={addFormProductOptions} />
          </Form.Item>
          <Form.Item
            name="content"
            label="举措内容"
            rules={[
              { required: true, message: '请输入举措内容' },
              { max: ACTION_ITEM_CONTENT_MAX_LENGTH, message: `不超过 ${ACTION_ITEM_CONTENT_MAX_LENGTH} 字` },
            ]}
          >
            <Input.TextArea rows={4} showCount maxLength={ACTION_ITEM_CONTENT_MAX_LENGTH} />
          </Form.Item>
          <Form.Item
            name="detail"
            label="举措详情（可选）"
            rules={[{ max: ACTION_ITEM_DETAIL_MAX_LENGTH, message: `不超过 ${ACTION_ITEM_DETAIL_MAX_LENGTH} 字` }]}
          >
            <Input.TextArea rows={3} showCount maxLength={ACTION_ITEM_DETAIL_MAX_LENGTH} />
          </Form.Item>
          <Form.Item name="painPointSnapshot" label="问题（可选）">
            <Input placeholder="需求痛点摘要" />
          </Form.Item>
          <Form.Item name="problemTypeSnapshot" label="问题类型（可选）">
            <Input />
          </Form.Item>
          <ActionItemRequirementLinkFields form={addForm} />
          {!watchedAddRequirementLinkEnabled ? (
            <>
              <Form.Item name="status" label="状态" initialValue="pending_evaluation" rules={[{ required: true }]}>
                <Select
                  options={getActionItemStatusSelectOptions('pending_evaluation')}
                  onChange={(status) => {
                    if (actionItemStatusRequiresEmptySchedule(status)) {
                      addForm.setFieldsValue({ scheduleAt: null })
                    }
                    if (actionItemStatusRequiresSchedule(status)) {
                      addForm.validateFields(['scheduleAt']).catch(() => {})
                    }
                  }}
                />
              </Form.Item>
              <Form.Item
                name="scheduleAt"
                label="排期时间"
                dependencies={['status']}
                rules={
                  addScheduleRequired
                    ? [{ required: true, message: '进行中须填写排期时间' }]
                    : []
                }
              >
                <DatePicker
                  className="w-full"
                  format="YYYY-MM-DD"
                  placeholder={
                    addScheduleDisabled
                      ? '当前状态无需排期'
                      : addScheduleRequired
                        ? '请选择排期（必填）'
                        : undefined
                  }
                  allowClear
                  disabled={addScheduleDisabled}
                />
              </Form.Item>
            </>
          ) : null}
        </Form>
      </Modal>

      <Modal
        title="导入举措"
        open={importOpen}
        onCancel={() => {
          setImportOpen(false)
          setImportPreview(null)
          setImportBatchFailures([])
        }}
        onOk={handleImportConfirm}
        confirmLoading={importing}
        okText="确认导入"
        destroyOnClose
      >
        <Typography.Paragraph type="secondary" className="!mb-3 !text-xs">
          支持「举措清单」工作表或
          <Button type="link" className="!h-auto !p-0 !text-xs" onClick={downloadActionItemImportTemplate}>
            下载模板
          </Button>
          ；仅「举措*（必填）」必填。问题等可选列留空时，首次关联反馈后自动补齐。填写需求工单时排期/状态列将被忽略。首次提出时间统一记为导入当天。「关联反馈」「需求工单」填多个单号时用换行、逗号或分号分隔（顿号会被当成一个整体单号）。
        </Typography.Paragraph>
        {importPreview ? (
          <>
            <Alert
              type={importPreview.errors.length ? 'warning' : 'info'}
              showIcon
              className="!mb-3"
              message={
                importPreview.upsert
                  ? `解析到 ${importPreview.rows.length} 条举措：新增 ${importPreview.upsert.createCount} 条，更新 ${importPreview.upsert.updateCount} 条（与库中「内容+产品」相同的举措）${
                      importPreview.errors.length ? `，${importPreview.errors.length} 行有误将跳过` : ''
                    }${importPreview.warnings?.length ? `，${importPreview.warnings.length} 条提示` : ''}`
                  : `解析到 ${importPreview.rows.length} 条可导入举措${
                      importPreview.errors.length ? `，${importPreview.errors.length} 行有误将跳过` : ''
                    }${importPreview.warnings?.length ? `，${importPreview.warnings.length} 条提示` : ''}`
              }
            />
            {importPreview.upsert?.updateCount > 0 ? (
              <Typography.Paragraph type="secondary" className="!mb-3 !text-xs">
                将更新的举措：仅覆盖文件中非空的列，留空的列保留库内现值；已锁定（已完成/不予实施/异常终止）的举措会更新失败并在明细中提示。
              </Typography.Paragraph>
            ) : null}
            {importPreview.warnings?.length > 0 ? (
              <ul className="mb-3 max-h-32 overflow-y-auto pl-5 text-xs text-amber-700">
                {importPreview.warnings.slice(0, 8).map((warn) => (
                  <li key={`${warn.row}-${warn.message}`}>
                    第 {warn.row} 行：{warn.message}
                  </li>
                ))}
                {importPreview.warnings.length > 8 ? (
                  <li>另有 {importPreview.warnings.length - 8} 条提示未展示</li>
                ) : null}
              </ul>
            ) : null}
            {importPreview.errors.length > 0 ? (
              <ul className="mb-0 max-h-32 overflow-y-auto pl-5 text-xs text-ink-600">
                {importPreview.errors.slice(0, 8).map((err) => (
                  <li key={`${err.row}-${err.error}`}>
                    第 {err.row} 行：{err.error}
                  </li>
                ))}
                {importPreview.errors.length > 8 ? (
                  <li>另有 {importPreview.errors.length - 8} 行错误未展示</li>
                ) : null}
              </ul>
            ) : null}
            {importBatchFailures.length > 0 ? (
              <>
                <Alert
                  type="error"
                  showIcon
                  className="!mt-3"
                  message={`本次导入 ${importBatchFailures.length} 条失败——请按下方明细修正文件后重新导入`}
                />
                <ul className="mb-0 mt-2 max-h-32 overflow-y-auto pl-5 text-xs text-red-600">
                  {importBatchFailures.map((fail) => (
                    <li key={`${fail.row}-${fail.error}`}>
                      第 {fail.row} 行：{fail.error}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        ) : null}
      </Modal>

      <ActionItemDrawer
        item={drawerItem}
        open={editOpen}
        onClose={requestCloseEditDrawer}
        form={editForm}
        canEdit={canEditAction}
        locked={editLocked}
        requirementLinked={editRequirementLinked}
        coreFieldsLocked={editCoreFieldsLocked || !canEditAction}
        scheduleDisabled={editScheduleDisabled || !canEditAction}
        scheduleRequired={editScheduleRequired}
        statusOptions={editStatusOptions}
        stale={editStale}
        onReloadStale={handleReloadStaleEdit}
        saving={saving}
        onSave={() => void handleEditSave()}
        onRequirementLinkModeChange={handleEditRequirementLinkModeChange}
        onStatusChange={handleEditStatusChange}
        feedbackByTicketId={drawerFeedbackByTicketId}
        onOpenTicket={openFeedbackByTicketId}
        onOpenGeneralization={openGeneralizationDrawer}
        productNameByKey={productNameByKey}
        linkedTicketIds={drawerItem?.linkedTicketIds || []}
      />

      {/* 举一反三详情抽屉（叠加层：举措抽屉点「已升级」标题打开，zIndex 1020；证据工单点击叠加工单抽屉 1010） */}
      <GeneralizationDetailDrawer
        issueId={generalizationIssueId}
        open={generalizationDrawerOpen}
        onClose={() => setGeneralizationDrawerOpen(false)}
        onSaved={() => void loadItems()}
        onOpenRecord={(link) => {
          // 证据工单 → 复用工单抽屉查找（ticketId 优先）
          if (link?.ticketId) openFeedbackByTicketId(link.ticketId)
        }}
      />

      <ActionItemConflictModal
        open={conflictOpen}
        actionLabel={editing?.productName || editing?.content?.slice(0, 20)}
        serverItem={conflictServerItem}
        draft={
          conflictDraft || {
            content: editing?.content || '',
            detail: editing?.detail || '',
            status: editing?.status || 'pending_evaluation',
            scheduleAt: editing?.scheduleAt || '',
            linkedRequirementTicketIds: editing?.linkedRequirementTicketIds || [],
          }
        }
        onReloadLatest={handleReloadLatestAfterConflict}
        onForceSave={handleForceSaveAfterConflict}
        onCancel={() => setConflictOpen(false)}
        forceSaving={forceSaving}
      />

      <FeedbackDrawer
        feedback={selectedFeedback}
        onClose={requestCloseDrawer}
        onSavedClose={closeDrawer}
        onDirtyChange={onDrawerDirtyChange}
      />
    </div>
  )
}
