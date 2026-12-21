import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Alert, Button, Checkbox, Empty, Modal, Popconfirm, Popover, Segmented, Select, Space, Spin, Table, Tabs, Tag, Tooltip, Typography, message } from 'antd'
import { DeleteOutlined, DownloadOutlined, ReloadOutlined, SettingOutlined, UploadOutlined, UnorderedListOutlined, ColumnWidthOutlined, ThunderboltOutlined } from '@ant-design/icons'
import { useInsights } from '../context/InsightsContext.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { useUserTicketReviews } from '../context/UserTicketReviewContext.jsx'
import { matchesMyReviewFilter } from '../domain/userTicketReview.js'
import { formatOwnedBackgroundTaskBanner } from '../domain/backgroundTaskLock.js'
import {
  clearFeedbackTicketIdSet,
  formatClusterTicketSetChipLabel,
  readFeedbackTicketIdSet,
} from '../lib/feedbackTicketIdSet.js'
import { useSharedBackgroundTaskBlock } from '../hooks/useSharedBackgroundTaskBlock.js'
import { useBulkRetagModal } from '../hooks/useBulkRetagModal.jsx'
import TaskHistoryPanel from '../components/TaskHistoryPanel.jsx'
import { DATA_SOURCE_LABELS } from '../domain/enums.js'
import {
  isImportMonthInPeriod,
  listMonthsInclusive,
  periodSpecFromId,
  periodSpecFromImportMonth,
  resolveInsightPeriod,
} from '../domain/insightPeriod.js'
import { usePeriodScope } from '../hooks/usePeriodScope.js'
import { SCHEMA_VERSION, DEFAULT_TENANT_ID } from '../domain/constants.js'
import { recordSourceType } from '../snapshots/recordScope.js'
import { PageHeader } from './Dashboard.shared.jsx'
import InsightPeriodPicker from '../components/InsightPeriodPicker.jsx'
import FeedbackTable from '../components/FeedbackTable.jsx'
import FeedbackDrawer from '../components/FeedbackDrawer.jsx'
import { useFeedbackDrawerSelection } from '../hooks/useFeedbackDrawerSelection.js'
import { useColumnResize } from '../hooks/useColumnResize.js'
import { sumColumnsWidth } from '../lib/columnWidths.js'
import FeedbackFilterBar from '../components/feedbacks/FeedbackFilterBar.jsx'
import FeedbackCompositeFilter from '../components/feedbacks/FeedbackCompositeFilter.jsx'
import PostUseVisitDrawer from '../components/feedbacks/PostUseVisitDrawer.jsx'
import SentimentBadge from '../components/SentimentBadge.jsx'
import { sentimentStats } from '../lib/analytics.js'
import { apiFetch } from '../lib/apiClient.js'
import ProblemRecognitionBanner from '../components/generalization/ProblemRecognitionBanner.jsx'
import { listResourcePools } from '../lib/productTaxonomy.js'
import { countByField } from '../lib/productAnalytics.js'
import {
  cascadeClearProductDependentFilters,
  filterPostUseQuickScopeRecords,
  libraryFilterOptionRecords,
  listFeedbackLibraryProducts,
  scopeFeedbacksByProduct,
} from '../lib/feedbackFilterScope.js'
import {
  countComplaintCauseL1,
  getComplaintCauseL1Display,
  isComplaintTicket,
} from '../domain/complaintCause.js'
import PermissionGate from '../components/auth/PermissionGate.jsx'
import { exportTicketAnalysisWithConfirm, getExportV3Headers } from '../lib/ticketAnalysisExport.js'
import ExportDesensitizeModal from '../components/feedbacks/ExportDesensitizeModal.jsx'
import { isLegacyDemoTicketId } from '../lib/desensitize.js'
import {
  countRecordsNeedingTicketLlmEnrichment,
  countRecordsNeedingJourneyLlmEnrichment,
  recordHasFullTicketLlmEnrichment,
  recordNeedsTicketLlmEnrichment,
  recordNeedsJourneyLlmEnrichment,
  TICKET_LLM_FILTER_HINTS,
} from '../lib/ticketAnalysis/ticketAnalysisSources.js'
import {
  downloadUnknownJourneyCsv,
  summarizeUnknownJourneyRecords,
  UNKNOWN_JOURNEY_REASON_LABELS,
} from '../lib/journeyRetagSummary.js'
import ImportAnalysisPanel from '../components/ImportAnalysisPanel.jsx'
import ImportCustomerRestorePanel from '../components/ImportCustomerRestorePanel.jsx'
import PostUseJiraTab from './PostUseJiraTab.jsx'
import { CUSTOMER_RESTORE_IMPORT_ENABLED } from '../lib/customerRestore/constants.js'
import ComplaintCauseReviewAdminModal from '../components/ComplaintCauseReviewAdminModal.jsx'
import { getEstablishedActionDisplay } from '../domain/establishedAction.js'
import {
  matchesCustomerNamesFilter,
  matchesCustomProblemCategoryFilter,
  matchesDiscussionStatusFeedbackFilter,
  matchesFollowUpFilters,
  matchesHandlingKeywordFilter,
  matchesListeningReviewedFilter,
  matchesOptionalTextFilter,
  matchesProblemCauseSourceFilter,
  matchesTodoStatusFilter,
  parseFeedbackSearchParams,
  patchFeedbackSearchParams,
} from '../lib/feedbackFilters.js'
import {
  listPostUseChannelFilterOptions,
  listPostUseRatingFilterOptions,
  matchesCommentKeywordFilter,
  matchesPostUseChannelFilter,
  matchesPostUseRatingFilter,
} from '../lib/postUseRating/libraryFilters.js'
import { hasOpenTicketTodos } from '../domain/ticketTodo.js'
import { normalizeDiscussionStatus } from '../domain/discussionStatus.js'
import {
  applyFeedbackFilterPatch,
  clearAllFeedbackFilters,
  createEmptyFeedbackFilters,
  FEEDBACK_CUSTOMER_VISIT_COMPOSITE_KEYS,
  FEEDBACK_POST_USE_COMPOSITE_KEYS,
  FEEDBACK_TICKET_COMPOSITE_KEYS,
  feedbackFiltersFromParsed,
  feedbackFiltersToUrlPatch,
  restrictFeedbackFiltersToKeys,
} from '../lib/feedbackFilterModel.js'
import {
  matchesPostUseQuickScopeFilter,
} from '../lib/postUseRating/libraryFilters.js'
import { matchesTicketActualDateRange } from '../domain/ticketActualDate.js'
import { isTicketSource } from '../lib/importUtils.js'
import {
  WORKBENCH_HOME,
  buildWorkbenchAnalysisUrl,
} from '../lib/workbenchAnalysisLink.js'
import {
  FEEDBACK_LANE_POST_USE,
  FEEDBACK_LANE_TICKETS,
  FEEDBACK_LANE_CUSTOMER_VISITS,
  POST_USE_LANE_HINT,
  POST_USE_LANE_VIEWS,
  POST_USE_VIEW_CALLBACK,
  POST_USE_VIEW_RAW,
  POST_USE_VIEW_TRACE,
  POST_USE_VIEW_VISIT,
  filterFeedbackRecordsForLane,
  isPostUseRatingLibraryRecord,
  resolveFeedbackLane,
  resolvePostUseLaneView,
} from '../domain/postUseRatingImport.js'
import {
  POST_USE_QUICK_SCOPE_OPTIONS,
} from '../lib/feedbackFilterModel.js'
import {
  isLegacyPostUseKeywordJourney,
  needsPostUseJourney,
} from '../lib/postUseRating/enrichPostUseJourney.js'
import { getCatalogProducts } from '../lib/productCatalogLoader.js'
import { scopePostUseRatingRecords } from '../lib/productCatalog/postUseRatingProducts.js'
import { customerVisitProductName, filterCustomerVisitRecords, indexVisitsById, loadVisitRecords } from '../lib/postUseRating/visitRecords.js'
import { deletePostUseVisit, deletePostUseVisits } from '../lib/postUseVisitClient.js'
import { buildPostUseCallbackRecommendations } from '../lib/postUseRating/callbackRecommendations.js'
import {
  buildPostUseCustomerVisitRows,
  downloadPostUseCustomerVisitExcel,
} from '../lib/postUseRating/customerVisitExport.js'
import { downloadPostUseRatingExcel } from '../lib/postUseRating/postUseRatingExport.js'
import { paginationShowTotal } from '../lib/paginationTotal.js'
import { canViewPostUseCallbackListTab } from '../domain/auth/permissions.js'
import PostUseCallbackListTab from './PostUseCallbackListTab.jsx'

/** 列表「自定义显示列」可切换的列。默认全部显示，用户可取消勾选。 */
const FEEDBACK_LIST_COLUMN_OPTIONS = [
  { key: 'requestScene', label: '请求场景' },
  { key: 'problemType', label: '问题类型' },
  { key: 'customProblemCategory', label: '问题分类（自定义）' },
  { key: 'journeyL1', label: '用户旅程' },
  { key: 'groupName', label: '客户名称' },
  { key: 'loginAccountName', label: '登录账号名称' },
  { key: 'resourcePool', label: '资源池' },
  // 2026-11-25 拍板：复核标记列（纳入听音/讨论状态）可隐藏；dataIndex 对齐 FeedbackTable 列
  { key: 'reviewFlags', label: '复核标记' },
]

/**
 * 用后即评 lane 视图标签映射（Segmented 单源派生，2026-11-21）：
 * key 真源 = domain/postUseRatingImport.js 的 POST_USE_LANE_VIEWS 白名单。
 */
const POST_USE_VIEW_LABELS = /** @type {Record<string, string>} */ ({
  [POST_USE_VIEW_RAW]: '原始数据',
  [POST_USE_VIEW_CALLBACK]: '建议回访/溯源清单',
  [POST_USE_VIEW_TRACE]: '产品部溯源',
  [POST_USE_VIEW_VISIT]: '省代表回访',
})

export default function Feedbacks() {
  const {
    feedbacks,
    feedbacksLoading,
    postUseRatingOnDemand,
    postUseSettledPeriodIds,
    postUseCacheGeneration,
    retagSession,
    importSession,
    currentPeriodId,
    currentPeriod,
    periods,
    periodsLoading,
    selectInsightPeriod,
    loadPostUseRatingForPeriod,
    settings,
    productCatalogMeta,
    syncSharedDataFromServer,
    startPostUseJourneyEnrichment,
    startPostUseOptimizationEnrichment,
    fetchPostUseJourneyPendingCount,
    postUseJourneyPending,
    adapter,
  } = useInsights()
  const { user } = useAuth()
  const { enabled: reviewEnabled, doneRecordIds } = useUserTicketReviews()
  const { remoteBannerText, ownedTasks, postUseJourneyBlocked, postUseJourneyBlockedTip } =
    useSharedBackgroundTaskBlock()
  const [journeyBusy, setJourneyBusy] = useState(false)
  // 2026-11-19 优化建议（自动生成）：省代表回访视图批量生成态 + 待生成计数
  const [optimizationBusy, setOptimizationBusy] = useState(false)
  const [visitOptimizationPending, setVisitOptimizationPending] = useState({ pending: 0, total: 0 })
  const [view, setView] = useState('table')
  const [hiddenColumns, setHiddenColumns] = useState(() => new Set())
  const [filters, setFilters] = useState(createEmptyFeedbackFilters)
  const [importAnalysisOpen, setImportAnalysisOpen] = useState(false)
  const [importCustomerRestoreOpen, setImportCustomerRestoreOpen] = useState(false)
  const [complaintCauseReviewOpen, setComplaintCauseReviewOpen] = useState(false)
  const [exportDesensitizeOpen, setExportDesensitizeOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [progressAlertDismissed, setProgressAlertDismissed] = useState(false)
  const [taskHistoryOpen, setTaskHistoryOpen] = useState(false)

  useEffect(() => {
    if (!retagSession.active) setProgressAlertDismissed(false)
  }, [retagSession.active])
  const [customerVisitRecords, setCustomerVisitRecords] = useState([])
  const [customerVisitLoading, setCustomerVisitLoading] = useState(false)
  const [selectedVisitRecord, setSelectedVisitRecord] = useState(null)
  // 2026-11-10 需求③：回访列表批量删除选中态（行选择）
  const [selectedVisitRecordKeys, setSelectedVisitRecordKeys] = useState([])
  const [searchParams, setSearchParams] = useSearchParams()
  const skipUrlSyncRef = useRef(false)
  const appliedPeriodParamRef = useRef('')
  const stickyChromeRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  const [stickyChromeHeight, setStickyChromeHeight] = useState(0)

  useLayoutEffect(() => {
    const chrome = stickyChromeRef.current
    if (!chrome) return undefined
    const syncOffset = () => setStickyChromeHeight(chrome.offsetHeight)
    syncOffset()
    const observer = new ResizeObserver(syncOffset)
    observer.observe(chrome)
    return () => observer.disconnect()
  }, [])

  const feedbackLane = useMemo(() => resolveFeedbackLane(searchParams), [searchParams])
  const isPostUseLane = feedbackLane === FEEDBACK_LANE_POST_USE
  const resolvedPostUseLaneView = useMemo(() => resolvePostUseLaneView(searchParams), [searchParams])
  // 2026-11-21 建议回访/溯源清单视图：可见性 = admin 或用户名白名单（canViewPostUseCallbackListTab）；
  // 无权限直达 view=callback 一律按 raw 处理（域层只管解析，权限 fallback 在本层）
  const canViewCallbackListTab = canViewPostUseCallbackListTab(user)
  const postUseLaneView =
    resolvedPostUseLaneView === POST_USE_VIEW_CALLBACK && !canViewCallbackListTab
      ? POST_USE_VIEW_RAW
      : resolvedPostUseLaneView
  const isPostUseCallbackView = isPostUseLane && postUseLaneView === POST_USE_VIEW_CALLBACK
  const isPostUseVisitView = isPostUseLane && postUseLaneView === POST_USE_VIEW_VISIT
  const isPostUseTraceView = isPostUseLane && postUseLaneView === POST_USE_VIEW_TRACE

  // 2026-11-10 列宽拖拽（方案 v2）：页面层持有三表宽度 override（父层持有、子层消费）。
  // FeedbackTable 双视图按 lane 分流 key（ticket / postUse），照抄 hiddenColumns 的
  // isPostUseLane 分流先例；回访表独立 key。localStorage 按 user.id 隔离（拍板）。
  const ticketLaneResize = useColumnResize({ tableKey: 'feedback.ticket', userId: user?.id })
  const postUseLaneResize = useColumnResize({ tableKey: 'feedback.postUse', userId: user?.id })
  const customerVisitResize = useColumnResize({ tableKey: 'customerVisit', userId: user?.id })
  // 当前 lane 生效实例（FeedbackTable 内部消费 decorateColumns；回访表用 customerVisitResize）
  const feedbackTableResize = isPostUseLane ? postUseLaneResize : ticketLaneResize

  const columnOptions = isPostUseLane
    ? FEEDBACK_LIST_COLUMN_OPTIONS.filter((opt) => opt.key === 'journeyL1')
    : FEEDBACK_LIST_COLUMN_OPTIONS
  const tableHiddenColumns = useMemo(() => {
    if (!isPostUseLane) return hiddenColumns
    const next = new Set(hiddenColumns)
    next.add('requestScene')
    next.add('problemType')
    next.add('customProblemCategory')
    next.add('resourcePool')
    return next
  }, [hiddenColumns, isPostUseLane])
  // 旧顶层 lane=customer_visits 下线：改写为 post_use&view=visit（旧书签/旧链接自动跳转）
  useEffect(() => {
    if (searchParams.get('lane') !== FEEDBACK_LANE_CUSTOMER_VISITS) return
    const next = patchFeedbackSearchParams(searchParams, {
      lane: FEEDBACK_LANE_POST_USE,
      view: POST_USE_VIEW_VISIT,
    })
    next.set('view', POST_USE_VIEW_VISIT)
    skipUrlSyncRef.current = true
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])
  // 用后即评 lane 内三视图切换；非本 lane 调用时不改 view
  const switchPostUseLaneView = useCallback(
    (view) => {
      skipUrlSyncRef.current = true
      const next = patchFeedbackSearchParams(searchParams, {
        lane: FEEDBACK_LANE_POST_USE,
        source: 'post_use_rating',
        view,
      })
      next.set('view', view)
      setSearchParams(next, { replace: true })
    },
    [searchParams, setSearchParams],
  )
  const isCustomerVisitLane = isPostUseVisitView
  const postUseLoadMonthIds = useMemo(() => {
    if (!currentPeriod) return currentPeriodId ? [currentPeriodId] : []
    const months = listMonthsInclusive(
      String(currentPeriod.startDate || '').slice(0, 7),
      String(currentPeriod.endDate || '').slice(0, 7),
    )
    return months.length
      ? months.map((month) => `period:month:${month}`)
      : currentPeriodId
        ? [currentPeriodId]
        : []
  }, [currentPeriod, currentPeriodId])
  const postUseListLoading =
    isPostUseLane &&
    postUseRatingOnDemand &&
    postUseLoadMonthIds.length > 0 &&
    postUseLoadMonthIds.some((periodId) => !postUseSettledPeriodIds.includes(periodId))
  // 周期覆盖月份（YYYY-MM 列表）：视图 2（产品部溯源）与省代表回访视图共用。
  // 2026-12-21 用户拍板：两 tab 的优化建议待生成计数与批量生成都只针对当前周期，
  // 统一取本集合，不再各自推导（省代表回访此前计数不带周期=系统全量、生成月份取自已加载记录）。
  const postUseTraceMonths = useMemo(
    () =>
      postUseLoadMonthIds
        .map((periodId) => String(periodId || '').replace(/^period:month:/, ''))
        .filter((month) => /^\d{4}-\d{2}$/.test(month)),
    [postUseLoadMonthIds],
  )
  const libraryLoading =
    isPostUseTraceView
      ? periodsLoading
      : periodsLoading ||
        feedbacksLoading ||
        (isCustomerVisitLane && customerVisitLoading) ||
        postUseListLoading
  const libraryLoadingTip =
    isCustomerVisitLane && customerVisitLoading
      ? '加载省代表回访…'
      : periodsLoading
        ? '加载数据周期…'
        : feedbacksLoading
          ? '加载反馈数据…'
          : '加载用后即评…'

  const switchFeedbackLane = useCallback(
    (lane, overrides = {}) => {
      // 两大类 Tab 筛选相互独立：切换时清空，避免条件串到另一 Tab
      const cleared = clearAllFeedbackFilters()
      if (lane === FEEDBACK_LANE_POST_USE) {
        cleared.dataSource = 'post_use_rating'
      }
      // 切换后可附加筛选（如从用后即评跳到工单时自动筛「有回访」）
      for (const [key, value] of Object.entries(overrides)) {
        if (value !== undefined && value !== null) cleared[key] = value
      }
      setFilters(cleared)
      skipUrlSyncRef.current = true
      const existingSetKey = searchParams.get('ticketIdSet')?.trim() || ''
      if (existingSetKey) clearFeedbackTicketIdSet(existingSetKey)
      const next = patchFeedbackSearchParams(searchParams, {
        ...feedbackFiltersToUrlPatch(cleared),
        lane,
        source: lane === FEEDBACK_LANE_POST_USE ? 'post_use_rating' : '',
        ticketIdSet: '',
      })
      setSearchParams(next, { replace: true })
    },
    [searchParams, setSearchParams],
  )

  const activePeriod = useMemo(
    () =>
      resolveInsightPeriod(
        currentPeriodId,
        currentPeriod ?? periods.find((p) => p.id === currentPeriodId),
        SCHEMA_VERSION,
        DEFAULT_TENANT_ID,
      ),
    [currentPeriodId, currentPeriod, periods],
  )
  const {
    selected,
    selectFeedback,
    setSelectedDirect,
    requestCloseDrawer,
    closeDrawer,
    onDrawerDirtyChange,
  } = useFeedbackDrawerSelection()

  const syncFiltersToUrl = useCallback(
    (nextFilters) => {
      skipUrlSyncRef.current = true
      setSearchParams(patchFeedbackSearchParams(searchParams, feedbackFiltersToUrlPatch(nextFilters)), {
        replace: true,
      })
    },
    [searchParams, setSearchParams],
  )

  const handleFiltersChange = useCallback(
    (next, meta) => {
      setFilters(next)
      if (meta?.syncUrl) syncFiltersToUrl(next)
    },
    [syncFiltersToUrl],
  )

  const handleClearFilters = useCallback(() => {
    const next = clearAllFeedbackFilters()
    if (isPostUseLane) next.dataSource = 'post_use_rating'
    setFilters(next)
    const ticketIdSetKey = searchParams.get('ticketIdSet')?.trim() || ''
    if (ticketIdSetKey) clearFeedbackTicketIdSet(ticketIdSetKey)
    skipUrlSyncRef.current = true
    setSearchParams(patchFeedbackSearchParams(searchParams, {
      ...feedbackFiltersToUrlPatch(next),
      ticketIdSet: '',
    }), { replace: true })
  }, [isPostUseLane, searchParams, setSearchParams])

  const refreshCustomerVisitRecords = useCallback(async () => {
    setCustomerVisitLoading(true)
    try {
      const records = await loadVisitRecords(adapter)
      setCustomerVisitRecords(records)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载省代表回访失败')
    } finally {
      setCustomerVisitLoading(false)
    }
  }, [adapter])

  // 2026-11-19 优化建议（自动生成）：回访视图进入/刷新时拉取待生成计数（与横幅同源）
  // 2026-12-21 用户拍板：计数只统计当前周期（带周期月份，与产品部溯源 tab 同口径；此前不带参数=系统全量）
  const refreshVisitOptimizationPending = useCallback(async () => {
    try {
      const qs = postUseTraceMonths.length
        ? `?importMonth=${encodeURIComponent(postUseTraceMonths.join('、'))}`
        : ''
      const res = await apiFetch(`/api/post-use-optimization/pending-count${qs}`)
      if (res && typeof res === 'object') {
        setVisitOptimizationPending({ pending: res.visitPending ?? 0, total: res.visitTotal ?? 0 })
      }
    } catch {
      /* 计数失败不阻塞视图 */
    }
  }, [postUseTraceMonths])

  useEffect(() => {
    if (isPostUseVisitView) void refreshVisitOptimizationPending()
  }, [isPostUseVisitView, customerVisitRecords.length, refreshVisitOptimizationPending])

  // 批量生成：只生成当前周期内的回访（2026-12-21 用户拍板；与待生成计数同口径）
  // 此前月份取自已加载的回访记录——范围随「加载了哪些记录」漂移，记录无合法月份时还会退化为全量。
  const runVisitOptimizationEnrichment = useCallback(async () => {
    if (optimizationBusy) return
    if (!visitOptimizationPending.pending) {
      message.info('当前没有待生成优化建议的回访')
      return
    }
    setOptimizationBusy(true)
    try {
      await startPostUseOptimizationEnrichment('visit', {
        importMonth: postUseTraceMonths.join('、') || undefined,
      })
      await Promise.all([refreshCustomerVisitRecords(), refreshVisitOptimizationPending()])
    } catch (err) {
      message.error(err instanceof Error ? err.message : '生成优化建议失败')
    } finally {
      setOptimizationBusy(false)
    }
  }, [
    optimizationBusy,
    visitOptimizationPending.pending,
    postUseTraceMonths,
    startPostUseOptimizationEnrichment,
    refreshCustomerVisitRecords,
    refreshVisitOptimizationPending,
  ])

  // 2026-11-10 需求③（常驻，权限对齐产品部回溯 = editRecord）：删除回访记录（单删+批量双模式）
  const handleDeleteVisitRecord = useCallback(async (record) => {
    if (!record?.id) return
    try {
      await deletePostUseVisit(record.id)
      message.success('已删除')
      setSelectedVisitRecordKeys((keys) => keys.filter((key) => key !== record.id))
      if (selectedVisitRecord?.id === record.id) setSelectedVisitRecord(null)
      await refreshCustomerVisitRecords()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除失败')
    }
  }, [refreshCustomerVisitRecords, selectedVisitRecord])

  const handleDeleteVisitRecords = useCallback(async (ids) => {
    if (!ids?.length) return
    try {
      const res = await deletePostUseVisits(ids)
      message.success(`已批量删除 ${res?.deleted ?? ids.length} 条`)
      setSelectedVisitRecordKeys([])
      await refreshCustomerVisitRecords()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '批量删除失败')
    }
  }, [refreshCustomerVisitRecords])

  const handleRefresh = useCallback(async () => {
    if (importSession?.active) {
      message.warning('数据导入进行中，请稍后再刷新')
      return
    }
    if (retagSession?.active) {
      message.warning('批量重新打标进行中，请稍后再刷新')
      return
    }
    if (ownedTasks?.some((task) => task.type === 'post_use_journey')) {
      message.warning('补全用户旅程进行中，请待完成后再刷新')
      return
    }
    setRefreshing(true)
    try {
      await syncSharedDataFromServer({ notify: false })
      await refreshCustomerVisitRecords()
      message.success('已刷新')
    } catch (err) {
      message.error(err instanceof Error ? err.message : '刷新失败')
    } finally {
      setRefreshing(false)
    }
  }, [importSession?.active, ownedTasks, retagSession?.active, syncSharedDataFromServer, refreshCustomerVisitRecords])

  // 用后即评 lane：按月加载（季/年拆月份，避免未入库周期 id 拉全量）
  useEffect(() => {
    if (!isPostUseLane) return
    for (const periodId of postUseLoadMonthIds) {
      void loadPostUseRatingForPeriod(periodId)
    }
  }, [isPostUseLane, postUseLoadMonthIds, loadPostUseRatingForPeriod, postUseCacheGeneration])

  // 用后即评 lane：拉取服务端「待补全用户旅程」计数，横幅/按钮显示用
  useEffect(() => {
    if (isPostUseLane) {
      void fetchPostUseJourneyPendingCount()
    }
  }, [isPostUseLane, currentPeriodId, fetchPostUseJourneyPendingCount])

  useEffect(() => {
    if (skipUrlSyncRef.current) {
      skipUrlSyncRef.current = false
      return
    }

    const periodId = searchParams.get('periodId')
    const month = searchParams.get('month')
    const periodSpec = periodSpecFromId(periodId)
      || (month && /^\d{4}-\d{2}$/.test(month) ? periodSpecFromImportMonth(month) : null)
    const periodParam = periodSpec ? (periodId || month) : ''
    if (periodParam && appliedPeriodParamRef.current !== periodParam) {
      appliedPeriodParamRef.current = periodParam
      void selectInsightPeriod(periodSpec)
    }

    const parsed = parseFeedbackSearchParams(searchParams)
    const { ticketIdSet: _ignoredTicketIdSet, ...parsedFilters } = parsed
    const lane = resolveFeedbackLane(searchParams)
    let next = feedbackFiltersFromParsed({
      ...parsedFilters,
      ticketIds: parsed.ticketIds,
    })
    if (lane === FEEDBACK_LANE_POST_USE) {
      next = restrictFeedbackFiltersToKeys(next, FEEDBACK_POST_USE_COMPOSITE_KEYS, {
        dataSource: 'post_use_rating',
      })
    } else if (lane === FEEDBACK_LANE_CUSTOMER_VISITS) {
      next = restrictFeedbackFiltersToKeys(next, FEEDBACK_CUSTOMER_VISIT_COMPOSITE_KEYS)
    }
    setFilters(next)
  }, [searchParams])

  useEffect(() => {
    setSelectedDirect(null)
  }, [currentPeriodId])

  useEffect(() => {
    void refreshCustomerVisitRecords()
  }, [refreshCustomerVisitRecords])

  const { periodFeedbacks, periodCount, totalInDb } = usePeriodScope({
    period: activePeriod,
  })

  const catalogProducts = useMemo(
    () => getCatalogProducts(),
    // productCatalogMeta.loadedAt 变化时重新取目录
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [feedbacks, productCatalogMeta?.loadedAt],
  )

  const customerVisitPeriodRecords = useMemo(() => {
    return (customerVisitRecords || []).filter((record) =>
      isImportMonthInPeriod(record.importMonth || record.visitMonth || '', activePeriod),
    )
  }, [customerVisitRecords, activePeriod])
  // 2026-12-18 设计 D22：反馈库「省代表回访」列/块按明细 customerVisitId 取回访记录，按 id 建索引
  const customerVisitById = useMemo(() => indexVisitsById(customerVisitRecords), [customerVisitRecords])

  const callbackRecommendationPool = useMemo(
    () =>
      buildPostUseCallbackRecommendations(feedbacks, {
        keyCustomers: settings?.postUseKeyCustomers,
        productNames: catalogProducts
          .filter((product) => product?.analysisPostUseRating)
          .map((product) => String(product.name || '').trim())
          .filter(Boolean),
      }),
    [feedbacks, settings?.postUseKeyCustomers, catalogProducts],
  )

  const filteredCustomerVisitRecords = useMemo(() => {
    return filterCustomerVisitRecords(customerVisitPeriodRecords, {
      product: filters.product,
      customerNames: filters.customerNames,
      catalog: catalogProducts,
    })
  }, [customerVisitPeriodRecords, filters.product, filters.customerNames, catalogProducts])

  const customerVisitTableRows = useMemo(() => {
    const rows = buildPostUseCustomerVisitRows(filteredCustomerVisitRecords, callbackRecommendationPool)
    return rows.map((row, index) => ({
      ...row,
      __record: filteredCustomerVisitRecords[index] || null,
    }))
  }, [filteredCustomerVisitRecords, callbackRecommendationPool])

  const ticketPeriodFeedbacks = useMemo(
    () => filterFeedbackRecordsForLane(periodFeedbacks, FEEDBACK_LANE_TICKETS),
    [periodFeedbacks],
  )

  const postUseAnalysisRecords = useMemo(() => {
    if (!isPostUseLane) return []
    return scopePostUseRatingRecords(
      periodFeedbacks.filter(isPostUseRatingLibraryRecord),
      catalogProducts,
    )
  }, [catalogProducts, isPostUseLane, periodFeedbacks])

  const postUseLibraryIds = useMemo(
    () => new Set(postUseAnalysisRecords.map((fb) => fb.id)),
    [postUseAnalysisRecords],
  )

  /** 周期内按大类可见条数。用后即评只计分析范围内的产品，不含回访。 */
  const laneVisiblePeriodCount = useMemo(() => {
    if (isCustomerVisitLane) return customerVisitPeriodRecords.length
    if (isPostUseLane) return postUseAnalysisRecords.length
    return periodFeedbacks.filter((fb) => {
      const t = recordSourceType(fb)
      return t === 'complaint_ticket' || t === 'consultation_ticket'
    }).length
  }, [
    periodFeedbacks,
    isPostUseLane,
    isCustomerVisitLane,
    customerVisitPeriodRecords.length,
    postUseAnalysisRecords.length,
  ])

  const legacyKeywordJourneys = useMemo(() => {
    if (!isPostUseLane) return []
    return postUseAnalysisRecords.filter((fb) => isLegacyPostUseKeywordJourney(fb))
  }, [isPostUseLane, postUseAnalysisRecords])

  // 列表「待打标」与按钮同源：服务端计数失败或尚未返回时，用当前已加载记录兜底
  const localPostUseJourneyTargets = useMemo(() => {
    if (!isPostUseLane) return []
    return postUseAnalysisRecords.filter((fb) => needsPostUseJourney(fb, settings))
  }, [isPostUseLane, postUseAnalysisRecords, settings])
  const pendingJourneyRecordIds = postUseJourneyPending.recordIds.length
    ? postUseJourneyPending.recordIds
    : localPostUseJourneyTargets.map((fb) => fb.id).filter(Boolean)
  const pendingJourneyCount = postUseJourneyPending.recordIds.length
    ? postUseJourneyPending.count
    : localPostUseJourneyTargets.length
  // 构成明细（服务端 breakdown；服务端不可用时兜底为 0）：llmUnknown = 模型已判「未识别环节」，
  // 默认不计入 pendingJourneyCount，仅在补全弹窗勾选重试时纳入。
  const pendingJourneyBreakdown = postUseJourneyPending.breakdown || { auto: 0, llmUnknown: 0, legacy: 0 }
  const llmUnknownPendingCount = pendingJourneyBreakdown.llmUnknown || 0

  const runPostUseJourneyEnrichment = useCallback(async (retryLlmUnknownJourneys = false, includeLegacyKeywordJourneys = false) => {
    if (postUseJourneyBlocked) return
    // 用服务端计数口径的 recordIds 作为补全 targets，与横幅显示数同源
    let recordIds = pendingJourneyRecordIds
    if (retryLlmUnknownJourneys || includeLegacyKeywordJourneys) {
      // 勾选项与横幅默认口径不同，按组合参数单独拉一次服务端计数
      try {
        const params = new URLSearchParams()
        if (currentPeriodId) params.set('periodId', currentPeriodId)
        if (retryLlmUnknownJourneys) params.set('retryLlmUnknownJourneys', 'true')
        if (includeLegacyKeywordJourneys) params.set('includeLegacyKeywordJourneys', 'true')
        const res = await apiFetch(
          `/api/storage/records/post-use-journey/pending-count?${params.toString()}`,
        )
        recordIds = Array.isArray(res?.recordIds) ? res.recordIds.filter((id) => typeof id === 'string' && id) : []
      } catch (err) {
        console.warn('[post-use-journey] 拉取勾选项待补全计数失败:', err)
        recordIds = postUseAnalysisRecords
          .filter((fb) => needsPostUseJourney(fb, settings, {
            includeLegacyKeywordJourneys,
            retryLlmUnknownJourneys,
          }))
          .map((fb) => fb.id)
          .filter(Boolean)
      }
    }
    if (!recordIds.length) {
      message.info('当前没有待补全旅程的评价')
      return
    }
    setJourneyBusy(true)
    try {
      await startPostUseJourneyEnrichment(recordIds, { includeLegacyKeywordJourneys, retryLlmUnknownJourneys })
    } catch (e) {
      if (e?.code === 'RETAG_CANCELLED') message.info('任务已取消')
      else message.error(e?.message || '旅程补全失败')
    } finally {
      setJourneyBusy(false)
    }
  }, [
    currentPeriodId,
    postUseAnalysisRecords,
    postUseJourneyBlocked,
    pendingJourneyRecordIds,
    settings,
    startPostUseJourneyEnrichment,
  ])

  const askPostUseJourneyEnrichment = useCallback(() => {
    if (postUseJourneyBlocked) return
    if (!legacyKeywordJourneys.length && !llmUnknownPendingCount) {
      void runPostUseJourneyEnrichment(false, false)
      return
    }
    let retryUnknown = false
    let includeLegacy = false
    Modal.confirm({
      title: '补全用户旅程',
      content: (
        <div className="flex flex-col gap-3">
          <Typography.Paragraph className="!mb-0">
            {pendingJourneyCount
              ? `将补全 ${pendingJourneyCount} 条空的、未识别的，或规则分没过门闸的评价。不看评分。`
              : '默认口径下没有待补全的评价。'}
          </Typography.Paragraph>
          {llmUnknownPendingCount > 0 && (
            <Checkbox
              defaultChecked={false}
              onChange={(event) => {
                retryUnknown = event.target.checked
              }}
            >
              同时重试模型已判「未识别环节」的评价（{llmUnknownPendingCount} 条）
            </Checkbox>
          )}
          {legacyKeywordJourneys.length > 0 && (
            <Checkbox
              defaultChecked={false}
              onChange={(event) => {
                includeLegacy = event.target.checked
              }}
            >
              同时按产品模板重打已有的关键词旅程（{legacyKeywordJourneys.length} 条）
            </Checkbox>
          )}
          {llmUnknownPendingCount > 0 && (
            <Typography.Text type="secondary" className="text-xs">
              模型已判未识别的评价不会自动重试（避免每次补全重跑同一批）；勾选后才按当前模型再试一轮。
            </Typography.Text>
          )}
        </div>
      ),
      okText: '开始补全',
      cancelText: '取消',
      onOk: () => {
        void runPostUseJourneyEnrichment(retryUnknown, includeLegacy)
      },
    })
  }, [
    legacyKeywordJourneys.length,
    llmUnknownPendingCount,
    postUseJourneyBlocked,
    pendingJourneyCount,
    runPostUseJourneyEnrichment,
  ])

  const filterOptionRecords = useMemo(
    () =>
      libraryFilterOptionRecords(
        isPostUseLane ? postUseAnalysisRecords : periodFeedbacks,
        feedbackLane,
      ),
    [feedbackLane, isPostUseLane, periodFeedbacks, postUseAnalysisRecords],
  )

  const handleProductChange = useCallback(
    (product) => {
      const scoped = scopeFeedbacksByProduct(filterOptionRecords, product || '')
      const next = cascadeClearProductDependentFilters(
        applyFeedbackFilterPatch('product', { product: product || '' }, filters),
        scoped,
      )
      setFilters(next)
      syncFiltersToUrl(next)
    },
    [filters, filterOptionRecords, syncFiltersToUrl],
  )

  const scopedFeedbacks = useMemo(
    () => scopeFeedbacksByProduct(filterOptionRecords, filters.product || undefined),
    [filterOptionRecords, filters.product],
  )

  const products = useMemo(() => {
    if (!isCustomerVisitLane) {
      // 2026-12-12 联动修正：产品下拉计数随「重点关注/显示全部」收窄——统计源与表格行
      // 过滤（filtered memo 的 matchesPostUseQuickScopeFilter 分支）同口径，避免计数恒为全量。
      const optionRecords = isPostUseLane
        ? filterPostUseQuickScopeRecords(filterOptionRecords, filters.postUseQuickScope)
        : filterOptionRecords
      return listFeedbackLibraryProducts(optionRecords, catalogProducts, feedbackLane)
    }
    const counts = new Map()
    for (const record of customerVisitPeriodRecords) {
      const name = customerVisitProductName(record, catalogProducts)
      if (name) counts.set(name, (counts.get(name) || 0) + 1)
    }
    return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  }, [isCustomerVisitLane, customerVisitPeriodRecords, catalogProducts, feedbackLane, filterOptionRecords, isPostUseLane, filters.postUseQuickScope])

  useEffect(() => {
    if (!filters.product) return
    if (isCustomerVisitLane && !customerVisitPeriodRecords.length) return
    if (products.some((item) => item.name === filters.product)) return
    handleProductChange('')
  }, [filters.product, handleProductChange, products, isCustomerVisitLane, customerVisitPeriodRecords.length])

  const pools = useMemo(
    () => listResourcePools(scopedFeedbacks, filters.product || undefined),
    [scopedFeedbacks, filters.product],
  )
  const problemTypes = useMemo(() => countByField(scopedFeedbacks, 'problemType'), [scopedFeedbacks])
  const complaintCauseOptions = useMemo(
    () => countComplaintCauseL1(scopedFeedbacks),
    [scopedFeedbacks],
  )
  const showComplaintCauseFilter = !filters.dataSource || filters.dataSource === 'complaint_ticket'
  const journeys = useMemo(() => countByField(scopedFeedbacks, 'journeyL1'), [scopedFeedbacks])
  const requestScenes = useMemo(() => countByField(scopedFeedbacks, 'requestScene'), [scopedFeedbacks])
  const ratingScoreOptions = useMemo(
    () => (isPostUseLane ? listPostUseRatingFilterOptions(scopedFeedbacks) : []),
    [isPostUseLane, scopedFeedbacks],
  )
  const channelOptions = useMemo(
    () => (isPostUseLane ? listPostUseChannelFilterOptions(scopedFeedbacks) : []),
    [isPostUseLane, scopedFeedbacks],
  )
  const unknownJourneySummary = useMemo(
    () => summarizeUnknownJourneyRecords(ticketPeriodFeedbacks),
    [ticketPeriodFeedbacks],
  )
  const missingTags = unknownJourneySummary.count
  const needsTicketLlmCount = useMemo(
    () => countRecordsNeedingTicketLlmEnrichment(ticketPeriodFeedbacks),
    [ticketPeriodFeedbacks],
  )
  const needsJourneyLlmCount = useMemo(
    () => countRecordsNeedingJourneyLlmEnrichment(ticketPeriodFeedbacks, settings),
    [ticketPeriodFeedbacks, settings],
  )

  const unknownReasonHint = useMemo(() => {
    if (!missingTags) return ''
    const parts = Object.entries(unknownJourneySummary.reasons)
      .filter(([, count]) => count > 0)
      .map(([key, count]) => `${UNKNOWN_JOURNEY_REASON_LABELS[key]} ${count} 条`)
    return parts.join('；')
  }, [missingTags, unknownJourneySummary.reasons])

  const legacyDemoTickets = useMemo(
    () => feedbacks.filter((fb) => isLegacyDemoTicketId(fb.ticketId)).length,
    [feedbacks],
  )

  const ticketIdSetKey = searchParams.get('ticketIdSet')?.trim() || ''
  const ticketIdSet = useMemo(
    () => readFeedbackTicketIdSet(ticketIdSetKey),
    [ticketIdSetKey],
  )

  const selectedTicketIdSet = useMemo(() => {
    if (ticketIdSet?.ticketIds.length) return new Set(ticketIdSet.ticketIds)
    if (filters.ticketIds.length) return new Set(filters.ticketIds)
    return null
  }, [ticketIdSet, filters.ticketIds])

  const ticketIdOptions = useMemo(() => {
    /** @type {Map<string, string>} */
    const map = new Map()
    for (const tid of filters.ticketIds) {
      if (tid) map.set(tid, tid)
    }
    for (const fb of filterOptionRecords) {
      const tid = fb.ticketId?.trim()
      if (tid) map.set(tid, tid)
    }
    return [...map.values()]
      .sort((a, b) => a.localeCompare(b))
      .map((tid) => ({ label: tid, value: tid }))
  }, [filterOptionRecords, filters.ticketIds])

  const customerNameOptions = useMemo(() => {
    /** @type {Map<string, string>} */
    const map = new Map()
    for (const name of filters.customerNames) {
      const trimmed = String(name || '').trim()
      if (trimmed) map.set(trimmed, trimmed)
    }
    for (const fb of filterOptionRecords) {
      const name = String(fb.customerName || '').trim()
      if (name) map.set(name, name)
    }
    return [...map.values()]
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))
      .map((name) => ({ label: name, value: name }))
  }, [filterOptionRecords, filters.customerNames])

  const visitCustomerNameOptions = useMemo(() => {
    /** @type {Map<string, string>} */
    const map = new Map()
    for (const name of filters.customerNames) {
      const trimmed = String(name || '').trim()
      if (trimmed) map.set(trimmed, trimmed)
    }
    for (const record of customerVisitPeriodRecords) {
      const name = String(record.customerName || '').trim()
      if (name) map.set(name, name)
    }
    return [...map.values()]
      .sort((a, b) => a.localeCompare(b, 'zh-CN'))
      .map((name) => ({ label: name, value: name }))
  }, [customerVisitPeriodRecords, filters.customerNames])

  const matchedEvidenceCount = useMemo(() => {
    if (!selectedTicketIdSet?.size) return 0
    let n = 0
    for (const fb of feedbacks) {
      if (fb.ticketId && selectedTicketIdSet.has(fb.ticketId)) n += 1
    }
    return n
  }, [feedbacks, selectedTicketIdSet])

  const ticketDateFilter = useMemo(() => {
    if (!filters.ticketDateFrom && !filters.ticketDateTo) return null
    return { from: filters.ticketDateFrom, to: filters.ticketDateTo }
  }, [filters.ticketDateFrom, filters.ticketDateTo])

  const filtered = useMemo(() => {
    if (isCustomerVisitLane) return []
    const baseList = selectedTicketIdSet?.size ? feedbacks : periodFeedbacks
    return baseList.filter((fb) => {
      if (selectedTicketIdSet?.size) {
        if (!fb.ticketId || !selectedTicketIdSet.has(fb.ticketId)) return false
      }
      // 两大类分流
      if (isPostUseLane) {
        if (!postUseLibraryIds.has(fb.id)) return false
      } else {
        const t = recordSourceType(fb)
        if (t !== 'complaint_ticket' && t !== 'consultation_ticket') return false
        // 工单侧也不展示用后即评 callback 独立行
        if (isPostUseRatingLibraryRecord(fb) || fb.dataSourceType === 'post_use_rating') return false
      }
      if (filters.product && (fb.product || fb.productName || '未标注产品') !== filters.product) return false
      if (!matchesOptionalTextFilter(fb.problemType, filters.problemType)) return false
      if (filters.complaintCauseL1) {
        if (!isComplaintTicket(fb)) return false
        if (getComplaintCauseL1Display(fb) !== filters.complaintCauseL1) return false
      }
      if (filters.journeyL1 && fb.journeyL1 !== filters.journeyL1) return false
      if (filters.resourcePool && (fb.resourcePool || '未标注资源池') !== filters.resourcePool) return false
      if (filters.dataSource && recordSourceType(fb) !== filters.dataSource) return false
      if (ticketDateFilter && !matchesTicketActualDateRange(fb, ticketDateFilter)) return false
      if (!matchesOptionalTextFilter(fb.requestScene, filters.requestScene)) return false
      if (
        !matchesFollowUpFilters(fb, {
          followUp: filters.followUp,
          followUpResolved: filters.followUpResolved,
          reasonDim: filters.reasonDim,
        })
      ) {
        return false
      }
      if (filters.ticketLlm === 'needs_llm' && !recordNeedsTicketLlmEnrichment(fb)) return false
      if (filters.ticketLlm === 'needs_journey_llm' && !recordNeedsJourneyLlmEnrichment(fb, settings))
        return false
      if (filters.ticketLlm === 'full_llm' && !recordHasFullTicketLlmEnrichment(fb)) return false
      if (
        reviewEnabled &&
        filters.myReview &&
        !matchesMyReviewFilter(filters.myReview, fb.id, doneRecordIds)
      ) {
        return false
      }
      if (!matchesTodoStatusFilter(fb, filters.todoStatus, { userId: user?.id })) return false
      if (!matchesListeningReviewedFilter(fb, filters.listeningReviewed)) return false
      if (!matchesDiscussionStatusFeedbackFilter(fb, filters.discussionStatus)) return false
      if (!matchesHandlingKeywordFilter(fb, filters.handlingKeyword)) return false
      if (!matchesCommentKeywordFilter(fb, filters.commentKeyword)) return false
      if (
        !matchesCustomProblemCategoryFilter(fb, filters.customProblemCategoryKeyword)
      )
        return false
      if (!matchesPostUseRatingFilter(fb, filters.ratingScore)) return false
      if (!matchesPostUseChannelFilter(fb, filters.channel)) return false
      if (!matchesCustomerNamesFilter(fb, filters.customerNames)) return false
      if (
        isPostUseLane &&
        filters.postUseQuickScope === 'attention' &&
        !matchesPostUseQuickScopeFilter(fb)
      ) {
        return false
      }
      if (
        filters.problemCauseSource &&
        !matchesProblemCauseSourceFilter(fb, filters.problemCauseSource)
      ) {
        return false
      }
      // G4-1 举一反三三态（工单侧）：linked=confirmed gen link / suggested=有 hint / none=均无
      // 匹配服务端 listRecords 附投影的 record.generalization flag（未附时视为 none）
      if (filters.generalization && !isPostUseLane) {
        const flag = String(fb.generalization || 'none')
        if (flag !== filters.generalization) return false
      }
      return true
    })
  }, [
    feedbacks,
    periodFeedbacks,
    selectedTicketIdSet,
    filters,
    ticketDateFilter,
    settings,
    reviewEnabled,
    doneRecordIds,
    user?.id,
    isPostUseLane,
    isCustomerVisitLane,
    postUseLibraryIds,
  ])

  const filteredSentiment = useMemo(() => sentimentStats(filtered), [filtered])
  const laneTotalInDb = isCustomerVisitLane ? customerVisitRecords.length : totalInDb

  // 2026-11-09：工单类与用后即评满意度来源都跳回工作台对应 Tab（显式 ?tab= 语义）；
  // 其余来源仍走洞察分析 · 用户情绪（那里才有多来源下钻维度）。
  const sentimentWorkbenchUrl = useMemo(() => {
    const source = filters.dataSource
    if (source && (isTicketSource(source) || source === 'post_use_rating')) {
      return `${WORKBENCH_HOME}?tab=${encodeURIComponent(source)}`
    }
    return buildWorkbenchAnalysisUrl({
      source: source || undefined,
      product: filters.product || undefined,
      journeyL1: filters.journeyL1 || undefined,
      tab: 'sentiment',
    })
  }, [filters.dataSource, filters.product, filters.journeyL1])

  const sentimentWorkbenchLabel = useMemo(() => {
    if (
      filters.dataSource &&
      (isTicketSource(filters.dataSource) || filters.dataSource === 'post_use_rating')
    ) {
      return `工作台 · ${DATA_SOURCE_LABELS[filters.dataSource]}`
    }
    return '洞察分析 · 用户情绪'
  }, [filters.dataSource])

  const handleExport = () => {
    if (isCustomerVisitLane) {
      downloadPostUseCustomerVisitExcel(
        filteredCustomerVisitRecords,
        callbackRecommendationPool,
        activePeriod?.label || '周期',
      )
      return
    }
    if (isPostUseLane) {
      downloadPostUseRatingExcel(filtered, activePeriod?.label || '周期')
      return
    }
    exportTicketAnalysisWithConfirm(filtered, {
      filePrefix: '反馈库',
      periodLabel: activePeriod?.label || '周期',
      totalInDb: periodCount,
      totalScopeLabel: '周期内',
    })
  }

  const handleExportUnknownJourney = () => {
    const ok = downloadUnknownJourneyCsv(ticketPeriodFeedbacks, '未识别旅程样本.csv')
    if (!ok) {
      message.info('当前没有未识别用户旅程的记录')
    }
  }

  const {
    openBulkRetagModal,
    openSentimentRetagModal,
    startScopedBulkRetag,
    bulkRetagBusy,
    bulkRetagDisabled,
    bulkRetagDisabledTip,
  } = useBulkRetagModal({ filteredRecords: filtered })

  const applyTicketLlmFilter = (value) => {
    handleFiltersChange(applyFeedbackFilterPatch('ticketLlm', { ticketLlm: value }, filters), {
      key: 'ticketLlm',
    })
  }

  return (
    <div>
      <PageHeader
        title="反馈库"
        desc={
          libraryLoading ? (
            libraryLoadingTip
          ) : isPostUseTraceView ? (
          <>
            产品部溯源：周期{activePeriod ? `（${activePeriod.label}）` : ''}内按 importMonth 交集过滤，存档条目来自建议回访/溯源清单。
          </>
          ) : isPostUseCallbackView ? (
          <>
            建议回访/溯源清单：周期{activePeriod ? `（${activePeriod.label}）` : ''}内命中「官网问卷类建议回访」或「投诉回访非10分」规则的记录，勾选后可导出、发送或存档到产品部溯源。
          </>
          ) : (
          <>
            库内 {laneTotalInDb} 条 · 本大类周期内 {laneVisiblePeriodCount} 条 · 当前筛选{' '}
            {isCustomerVisitLane ? customerVisitTableRows.length : filtered.length}{' '}
            条
            {activePeriod ? `（${activePeriod.label}）` : ''}
            {!isCustomerVisitLane && periodCount !== laneVisiblePeriodCount ? (
              <span className="text-ink-400"> · 周期全量 {periodCount}</span>
            ) : null}
            {filtered.length > 0 && !isPostUseLane && !isCustomerVisitLane ? (
              <>
                {' · '}
                负面类{' '}
                <span className="font-semibold tabular-nums text-red-600">
                  {filteredSentiment.negativeCount}（{filteredSentiment.negativePct}%）
                </span>
                {' · '}
                加急{' '}
                <span className="font-semibold tabular-nums text-rose-600">
                  {filteredSentiment.urgentCount}（{filteredSentiment.urgentPct}%）
                </span>
                {' · '}
                <Link
                  to={sentimentWorkbenchUrl}
                  className="font-medium text-brand-600 hover:text-brand-700"
                >
                  {sentimentWorkbenchLabel} →
                </Link>
              </>
            ) : null}
          </>
          )
        }
      />

      {importSession.active && !ownedTasks?.some((task) => task.type === 'import') && (
        <Alert
          className="page-section-sm"
          type="warning"
          showIcon
          title="数据导入进行中"
          description={
            <span>
              {formatOwnedBackgroundTaskBanner({
                type: 'import',
                progress: importSession.progress,
                meta: {
                  dataMonth: importSession.dataMonth,
                  dataSourceType: importSession.dataSourceType,
                },
              })}
              <span className="text-ink-500">。可在「打标任务」中查看执行结果或取消。</span>
            </span>
          }
        />
      )}

      {ownedTasks?.length > 0 && (
        <Alert
          className="page-section-sm"
          type="info"
          showIcon
          title="打标任务进行中"
          description={
            <span>
              {ownedTasks.map((task) => formatOwnedBackgroundTaskBanner(task)).join('；')}
              <span className="text-ink-500">。可在「打标任务」中查看执行结果或取消。</span>
            </span>
          }
        />
      )}

      {remoteBannerText && (
        <Alert
          className="page-section-sm"
          type="info"
          showIcon
          title="团队后台任务进行中"
          description={remoteBannerText}
        />
      )}

      {retagSession.active && !progressAlertDismissed && !ownedTasks?.some((task) => task.type === 'retag') && (
        <Alert
          className="page-section-sm"
          type="info"
          showIcon
          closable
          onClose={() => setProgressAlertDismissed(true)}
          title="打标进行中"
          description={
            <span>
              {formatOwnedBackgroundTaskBanner({
                type: 'retag',
                progress: retagSession.progress,
                meta: { periodStart: retagSession.periodStart },
              })}
              <span className="text-ink-500">。可在「打标任务」中查看执行结果或取消。</span>
            </span>
          }
        />
      )}

      <div className="page-toolbar">
        <InsightPeriodPicker />
      </div>
      <Tabs
        className="feedback-lane-tabs page-sticky-chrome mb-2 [&_.ant-tabs-nav]:!mb-0 [&_.ant-tabs-content-holder]:hidden [&_.ant-tabs-tab]:text-[14px] [&_.ant-tabs-tab]:font-bold [&_.ant-tabs-tab-btn]:text-[14px] [&_.ant-tabs-tab-btn]:font-bold"
        activeKey={feedbackLane}
        onChange={(key) => switchFeedbackLane(String(key))}
        tabBarExtraContent={
          <Button
            icon={<UnorderedListOutlined />}
            onClick={() => setTaskHistoryOpen(true)}
            size="small"
          >
            打标任务
          </Button>
        }
        items={[
          { key: FEEDBACK_LANE_TICKETS, label: '投诉咨询工单' },
          { key: FEEDBACK_LANE_POST_USE, label: '用后即评满意度' },
        ]}
      />

      {isPostUseLane && (
        <Segmented
          className="page-section-sm mb-1"
          value={postUseLaneView}
          onChange={(value) => switchPostUseLaneView(value)}
          // 受控单源（11-04 拍板）：选项从 POST_USE_LANE_VIEWS 白名单派生 + label 映射，
          // 禁止另写独立数组（2026-11-21 callback 视图接入时收敛）；
          // callback 项受 canViewCallbackListTab 门控，无权限不渲染
          options={POST_USE_LANE_VIEWS.filter(
            (view) => view !== POST_USE_VIEW_CALLBACK || canViewCallbackListTab,
          ).map((view) => ({
            label: POST_USE_VIEW_LABELS[view],
            value: view,
          }))}
        />
      )}

      {isPostUseLane && postUseLaneView === POST_USE_VIEW_RAW && (
        <Alert
          className="mt-0"
          type="info"
          showIcon
          title="用后即评满意度"
          description={
            <>
              {POST_USE_LANE_HINT}{' '}
              <Button type="link" className="!px-0" onClick={() => switchFeedbackLane(FEEDBACK_LANE_TICKETS, { followUp: 'has' })}>
                切换到投诉咨询工单
              </Button>
            </>
          }
        />
      )}

      {legacyDemoTickets > 0 && (
        <Alert
          className="page-section-sm"
          type="error"
          showIcon
          title={`检测到 ${legacyDemoTickets} 条旧版演示数据`}
          description="请重新导入真实工单，列映射选择「工单流水号」。"
        />
      )}

      {!isCustomerVisitLane && !isPostUseLane && (
        <ProblemRecognitionBanner />
      )}

      {isPostUseLane && postUseLaneView === POST_USE_VIEW_RAW && pendingJourneyCount > 0 && (
        <Alert
          className="page-section-sm"
          type="warning"
          showIcon
          title={`有 ${pendingJourneyCount} 条评价待补全用户旅程`}
          description={
            llmUnknownPendingCount > 0
              ? `只含已开启用后即评分析的产品，不看评分。仅补用户旅程，不走投诉/咨询打标。其中模型已判「未识别环节」的 ${llmUnknownPendingCount} 条不再自动重试，可在补全弹窗勾选重试。`
              : '只含已开启用后即评分析的产品，不看评分。仅补用户旅程，不走投诉/咨询打标。'
          }
          action={
            <PermissionGate permission="retag">
              <Tooltip title={postUseJourneyBlocked ? postUseJourneyBlockedTip : undefined}>
                <span className="inline-block">
                  <Button
                    type="primary"
                    size="small"
                    loading={journeyBusy}
                    disabled={postUseJourneyBlocked}
                    onClick={() => askPostUseJourneyEnrichment()}
                  >
                    补全用户旅程
                  </Button>
                </span>
              </Tooltip>
            </PermissionGate>
          }
        />
      )}

      {!isCustomerVisitLane &&
        !isPostUseLane &&
        (needsTicketLlmCount > 0 ||
          needsJourneyLlmCount > 0 ||
          missingTags > 0 ||
          filters.ticketIds.length > 0 ||
          ticketIdSetKey) && (
        <div className="page-section page-stack">
          {(needsTicketLlmCount > 0 || needsJourneyLlmCount > 0) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-sky-100 bg-sky-50/50 px-3 py-1.5 text-sm text-sky-900">
              {needsTicketLlmCount > 0 && (
                <span
                  className="inline-flex flex-wrap items-center gap-2"
                  title="客户请求或痛点仍为规则/人工/导入打标；多为导入时未配置 API Key 或额度不足"
                >
                  <span>{needsTicketLlmCount} 条客户请求/痛点/问题原因待 LLM</span>
                  <PermissionGate permission="retag">
                    {bulkRetagDisabled ? (
                      <Tooltip title={bulkRetagDisabledTip}>
                        <span className="inline-block">
                          <Button
                            size="small"
                            type="link"
                            className="!px-0 !h-auto"
                            loading={bulkRetagBusy}
                            disabled
                          >
                            补打
                          </Button>
                        </span>
                      </Tooltip>
                    ) : (
                      <Button
                        size="small"
                        type="link"
                        className="!px-0 !h-auto"
                        onClick={() => {
                          applyTicketLlmFilter('needs_llm')
                          startScopedBulkRetag('needs_ticket_llm')
                        }}
                      >
                        补打
                      </Button>
                    )}
                  </PermissionGate>
                </span>
              )}
              {needsTicketLlmCount > 0 && needsJourneyLlmCount > 0 && (
                <span className="text-sky-300" aria-hidden>
                  |
                </span>
              )}
              {needsJourneyLlmCount > 0 && (
                <span
                  className="inline-flex flex-wrap items-center gap-2"
                  title={TICKET_LLM_FILTER_HINTS.needs_journey_llm}
                >
                  <span>{needsJourneyLlmCount} 条待 LLM（旅程）</span>
                  <PermissionGate permission="retag">
                    {bulkRetagDisabled ? (
                      <Tooltip title={bulkRetagDisabledTip}>
                        <span className="inline-block">
                          <Button
                            size="small"
                            type="link"
                            className="!px-0 !h-auto"
                            loading={bulkRetagBusy}
                            disabled
                          >
                            补打旅程
                          </Button>
                        </span>
                      </Tooltip>
                    ) : (
                      <Button
                        size="small"
                        type="link"
                        className="!px-0 !h-auto"
                        onClick={() => {
                          applyTicketLlmFilter('needs_journey_llm')
                          startScopedBulkRetag('needs_journey_llm')
                        }}
                      >
                        补打旅程
                      </Button>
                    )}
                  </PermissionGate>
                </span>
              )}
            </div>
          )}

          {missingTags > 0 && (
            <Alert
              type="warning"
              showIcon
              title={`有 ${missingTags} 条工单的用户旅程仍为「未识别环节」`}
              description={
                <>
                  {unknownReasonHint ? `主要原因：${unknownReasonHint}。` : null}
                  可批量重新打标，或导出样本排查产品与旅程模板配置。
                </>
              }
              action={
                <Space wrap>
                  <Button size="small" onClick={handleExportUnknownJourney}>
                    导出未识别样本
                  </Button>
                  <PermissionGate permission="retag">
                    {bulkRetagDisabled ? (
                      <Tooltip title={bulkRetagDisabledTip}>
                        <span className="inline-block">
                          <Button
                            size="small"
                            type="primary"
                            loading={bulkRetagBusy}
                            disabled
                          >
                            批量重新打标
                          </Button>
                        </span>
                      </Tooltip>
                    ) : (
                      <Button
                        size="small"
                        type="primary"
                        loading={bulkRetagBusy}
                        onClick={openBulkRetagModal}
                      >
                        批量重新打标
                      </Button>
                    )}
                  </PermissionGate>
                </Space>
              }
            />
          )}

          {ticketIdSetKey && !ticketIdSet ? (
            <Alert
              type="warning"
              showIcon
              title="依据工单集已失效，请从看板重新打开"
            />
          ) : null}

          {ticketIdSet ? (
            <Alert
              type="info"
              showIcon
              title={formatClusterTicketSetChipLabel(ticketIdSet.ticketIds.length, matchedEvidenceCount)}
              description={
                matchedEvidenceCount > 0
                  ? '含当前库内跨周期记录。'
                  : '当前主题依据工单号在库内暂无匹配记录。'
              }
            />
          ) : filters.ticketIds.length > 0 ? (
            <Alert
              type="info"
              showIcon
              title={formatClusterTicketSetChipLabel(filters.ticketIds.length, matchedEvidenceCount)}
              description={
                matchedEvidenceCount > 0
                  ? '含当前库内跨周期记录。'
                  : '当前筛选工单号在库内暂无匹配记录。'
              }
            />
          ) : null}
        </div>
      )}

      <div
        className={`page-card overflow-visible !pt-0 ${
          needsTicketLlmCount > 0 ||
          needsJourneyLlmCount > 0 ||
          missingTags > 0 ||
          filters.ticketIds.length > 0 ||
          ticketIdSetKey
            ? 'page-section-sm'
            : 'page-section'
        }`}
      >
      {/* 布局一致性（11-09 方案 A 用户拍板）：溯源视图的共享 chrome 不渲染——
          PostUseJiraTab 自带同款卡片内嵌吸顶工具条（白底 -mx-4/px-4），
          保留外层会形成双层 sticky top-0 叠压、工具条盖住提示文字。
          stickyChromeRef 的测量随之悬空，但溯源视图不消费 stickyChromeHeight
          （FeedbackTable/CustomerVisitTable 均不在此分支渲染），无副作用。
          2026-11-21 建议回访/溯源清单视图同款排除——PostUseCallbackListTab 自带
          工具条+产品筛选；共享 chrome 的导出/表格卡片切换/自定义显示列/评价筛选
          均不作用于清单，保留外层会双层叠压且按钮误导。 */}
      {!isPostUseTraceView && !isPostUseCallbackView && (
      <div
        ref={stickyChromeRef}
        className="sticky top-0 z-20 -mx-4 rounded-t-lg border-b border-ink-100 bg-white px-4 pb-3 pt-4"
      >
        <div className="flex w-full flex-wrap items-start gap-2">
        {isCustomerVisitLane ? (
          <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Space wrap>
              <span className="inline-flex items-center gap-1">
                <Typography.Text className="shrink-0 text-sm text-ink-600">产品</Typography.Text>
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder="全部产品"
                  className="min-w-[180px]"
                  value={filters.product || undefined}
                  options={products.map((item) => ({ value: item.name, label: `${item.name} (${item.count})` }))}
                  onChange={(value) => {
                    const next = { ...filters, product: value || '' }
                    handleFiltersChange(next, { syncUrl: true })
                  }}
                  getPopupContainer={() => document.body}
                />
              </span>
              {/* 2026-11-19 优化建议（自动生成）：批量入口（retag 权限；待生成计数驱动） */}
              <PermissionGate permission="retag">
                <Tooltip
                  title={
                    visitOptimizationPending.pending
                      ? `待生成 ${visitOptimizationPending.pending} 条（共 ${visitOptimizationPending.total} 条回访）`
                      : '当前没有待生成的回访（已生成或无语料）'
                  }
                >
                  <span className="inline-block">
                    <Button
                      icon={<ThunderboltOutlined />}
                      loading={optimizationBusy}
                      disabled={!visitOptimizationPending.pending}
                      onClick={() => void runVisitOptimizationEnrichment()}
                    >
                      生成优化建议{visitOptimizationPending.pending ? `（${visitOptimizationPending.pending}）` : ''}
                    </Button>
                  </span>
                </Tooltip>
              </PermissionGate>
              <Button
                icon={<UploadOutlined />}
                disabled={!filteredCustomerVisitRecords.length}
                onClick={handleExport}
              >
                导出
              </Button>
              {/* 2026-11-10 需求③：批量删除（权限对齐产品部回溯 tab = editRecord） */}
              {['admin', 'editor', 'partial_editor'].includes(user?.role) ? (
                <Popconfirm
                  title={`确定删除选中的 ${selectedVisitRecordKeys.length} 条？`}
                  description="将联动取消建议回访清单的已纳入标记并重置勾选。"
                  disabled={!selectedVisitRecordKeys.length}
                  onConfirm={() => void handleDeleteVisitRecords(selectedVisitRecordKeys)}
                >
                  <Button danger icon={<DeleteOutlined />} disabled={!selectedVisitRecordKeys.length}>
                    批量删除
                  </Button>
                </Popconfirm>
              ) : null}
              <Button
                icon={<ReloadOutlined />}
                loading={refreshing || customerVisitLoading}
                onClick={() => void handleRefresh()}
              >
                刷新
              </Button>
            </Space>
          </div>
          <div className="flex w-full flex-wrap items-start gap-2">
            <FeedbackCompositeFilter
              className="min-w-0 flex-1"
              filters={filters}
              onFiltersChange={handleFiltersChange}
              onClearFilters={handleClearFilters}
              options={{
                filterKeys: FEEDBACK_CUSTOMER_VISIT_COMPOSITE_KEYS,
                customerNameOptions: visitCustomerNameOptions,
                products: products.filter((item) => item.count > 0),
                emptyPlaceholder: '选择属性筛选（客户名称、产品）',
              }}
            />
          </div>
          </>
        ) : (
        <div className="w-full space-y-2">
          {ticketIdSet ? (
            <Tag
              color="blue"
              closable
              onClose={(event) => {
                event.preventDefault()
                clearFeedbackTicketIdSet(ticketIdSetKey)
                skipUrlSyncRef.current = true
                setSearchParams(patchFeedbackSearchParams(searchParams, { ticketIdSet: '' }), { replace: true })
              }}
            >
              {formatClusterTicketSetChipLabel(ticketIdSet.ticketIds.length, matchedEvidenceCount)}
            </Tag>
          ) : null}
        {isPostUseLane && postUseLaneView === POST_USE_VIEW_RAW ? (
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              size="small"
              value={filters.postUseQuickScope || 'attention'}
              onChange={(value) => {
                handleFiltersChange(
                  applyFeedbackFilterPatch('postUseQuickScope', { postUseQuickScope: value }, filters),
                  { key: 'postUseQuickScope', syncUrl: true },
                )
              }}
              options={POST_USE_QUICK_SCOPE_OPTIONS.map((item) => ({
                label: item.label,
                value: item.value,
              }))}
            />
            <Typography.Text type="secondary" className="text-xs">
              重点关注 = 非 10 分，或 10 分但反馈原因含负面表述
            </Typography.Text>
          </div>
        ) : null}
        <FeedbackFilterBar
          filters={filters}
          onFiltersChange={handleFiltersChange}
          onProductChange={handleProductChange}
          onClearFilters={handleClearFilters}
          showComplaintCauseFilter={showComplaintCauseFilter}
          showMyReviewFilter={reviewEnabled}
          options={{
            ticketIdOptions,
            customerNameOptions,
            products,
            problemTypes,
            complaintCauseOptions,
            journeys,
            resourcePools: pools,
            requestScenes,
            filterKeys: isPostUseLane ? FEEDBACK_POST_USE_COMPOSITE_KEYS : FEEDBACK_TICKET_COMPOSITE_KEYS,
            emptyPlaceholder: isPostUseLane
              ? '选择属性筛选（评分、渠道、原文、客户…）'
              : '选择属性筛选（工单号、客户、内容、日期…）',
            ratingScoreOptions,
            channelOptions,
          }}
          actions={
            <>
              {!isPostUseLane && (
                <Tooltip title="按工单号覆盖库内已有分析字段；列含义与必填项见下载模板表头（带 * 为必填）">
                  <Button icon={<DownloadOutlined />} onClick={() => setImportAnalysisOpen(true)}>
                    导入分析结果
                  </Button>
                </Tooltip>
              )}
              {!isPostUseLane && CUSTOMER_RESTORE_IMPORT_ENABLED ? (
                <PermissionGate permission="import">
                  <Tooltip title="临时：按工单号回填已脱敏工单的客户名称/编码。1～7 月已复原。8 月及以后数据会自带这些字段，完成后可下架。">
                    <Button onClick={() => setImportCustomerRestoreOpen(true)}>
                      复原客户信息（临时）
                    </Button>
                  </Tooltip>
                </PermissionGate>
              ) : null}
              <Button
                icon={<UploadOutlined />}
                disabled={!filtered.length}
                onClick={isPostUseLane ? handleExport : () => setExportDesensitizeOpen(true)}
              >
                {isPostUseLane ? '导出' : '导出分析结果'}
              </Button>
              {!isPostUseLane && user?.role === 'admin' ? (
                <Button onClick={() => setComplaintCauseReviewOpen(true)}>投诉原因复核</Button>
              ) : null}
              {!isPostUseLane && (
                <PermissionGate permission="retag">
                  {bulkRetagDisabled ? (
                    <Tooltip title={bulkRetagDisabledTip}>
                      <span className="inline-block">
                        <Button disabled loading={bulkRetagBusy}>
                          批量重新打标
                        </Button>
                      </span>
                    </Tooltip>
                  ) : (
                    <Button loading={bulkRetagBusy} onClick={openBulkRetagModal}>
                      批量重新打标
                    </Button>
                  )}
                  {bulkRetagDisabled ? (
                    <Tooltip title={bulkRetagDisabledTip}>
                      <span className="inline-block">
                        <Button disabled loading={bulkRetagBusy}>
                          只重打用户情绪
                        </Button>
                      </span>
                    </Tooltip>
                  ) : (
                    <Button loading={bulkRetagBusy} onClick={openSentimentRetagModal}>
                      只重打用户情绪
                    </Button>
                  )}
                </PermissionGate>
              )}
              {isPostUseLane && (
                <PermissionGate permission="retag">
                  <Tooltip title={postUseJourneyBlocked ? postUseJourneyBlockedTip : undefined}>
                    <span className="inline-block">
                      <Button
                        loading={journeyBusy}
                        disabled={
                          postUseJourneyBlocked ||
                          (!pendingJourneyCount && !legacyKeywordJourneys.length && !llmUnknownPendingCount)
                        }
                        onClick={() => askPostUseJourneyEnrichment()}
                      >
                        补全用户旅程
                        {pendingJourneyCount
                          ? `（${pendingJourneyCount}）`
                          : ''}
                      </Button>
                    </span>
                  </Tooltip>
                </PermissionGate>
              )}
              <Segmented
                value={view}
                options={[
                  { label: '表格', value: 'table' },
                  { label: '卡片', value: 'cards' },
                ]}
                onChange={setView}
              />
              {view === 'table' && !isCustomerVisitLane ? (
                <Popover
                  trigger="click"
                  title="自定义显示列"
                  content={
                    <div className="flex flex-col gap-2">
                      {columnOptions.map((opt) => (
                        <Checkbox
                          key={opt.key}
                          checked={!hiddenColumns.has(opt.key)}
                          onChange={(e) => {
                            setHiddenColumns((prev) => {
                              const next = new Set(prev)
                              if (e.target.checked) next.delete(opt.key)
                              else next.add(opt.key)
                              return next
                            })
                          }}
                        >
                          {opt.label}
                        </Checkbox>
                      ))}
                    </div>
                  }
                >
                  <Button icon={<SettingOutlined />}>自定义显示列</Button>
                </Popover>
              ) : null}
              {/* 2026-11-10 列宽拖拽：重置当前 lane 的自定义列宽（localStorage 同步清除）。
                  仅存在自定义宽度时显示，避免常驻噪音。双击手柄可重置单列（见 useColumnResize）。
                  回访 lane 走 customerVisitResize，工单/评价 lane 走 feedbackTableResize（lane 分流）。 */}
              {view === 'table' && !isCustomerVisitLane && feedbackTableResize.hasCustomWidths ? (
                <Button
                  icon={<ColumnWidthOutlined />}
                  onClick={() => feedbackTableResize.resetAllColumnWidths()}
                >
                  重置列宽
                </Button>
              ) : null}
              {isCustomerVisitLane && customerVisitResize.hasCustomWidths ? (
                <Button
                  icon={<ColumnWidthOutlined />}
                  onClick={() => customerVisitResize.resetAllColumnWidths()}
                >
                  重置列宽
                </Button>
              ) : null}
              <Button
                icon={<ReloadOutlined />}
                loading={refreshing}
                onClick={() => void handleRefresh()}
              >
                刷新
              </Button>
            </>
          }
        />
        </div>
        )}
      </div>
      </div>
      )}

      {libraryLoading ? (
          <div className="flex min-h-[320px] items-center justify-center py-16">
            <Spin size="large" description={libraryLoadingTip} />
          </div>
        ) : isPostUseCallbackView ? (
          <PostUseCallbackListTab
            onOpenTicket={(record) => selectFeedback(record)}
            onNavigateToTrace={() => switchPostUseLaneView(POST_USE_VIEW_TRACE)}
          />
        ) : isPostUseTraceView ? (
          <PostUseJiraTab
            months={postUseTraceMonths}
            periodLabel={activePeriod?.label || ''}
            onStartOptimization={
              ['admin', 'editor'].includes(user?.role)
                ? () =>
                    startPostUseOptimizationEnrichment('trace', {
                      importMonth: postUseTraceMonths.join('、') || undefined,
                    })
                : undefined
            }
          />
        ) : isCustomerVisitLane ? (
          <CustomerVisitTable
            rows={customerVisitTableRows}
            onSelect={(record) => setSelectedVisitRecord(record)}
            stickyOffset={stickyChromeHeight}
            canDelete={['admin', 'editor', 'partial_editor'].includes(user?.role)}
            onDelete={(record) => void handleDeleteVisitRecord(record)}
            selectedRowKeys={selectedVisitRecordKeys}
            onSelectedRowKeysChange={setSelectedVisitRecordKeys}
            resize={customerVisitResize}
          />
        ) : view === 'table' ? (
            <FeedbackTable
              key={currentPeriodId || 'no-period'}
              items={filtered}
              /* 2026-11-09 拍板：用后即评原始数据 tab 去详情抽屉——行不可点击；工单 lane 照常 */
              onSelect={isPostUseLane ? undefined : selectFeedback}
              reviewEnabled={reviewEnabled}
              doneRecordIds={doneRecordIds}
              dataSource={isPostUseLane ? 'post_use_rating' : filters.dataSource || ''}
              hiddenColumns={tableHiddenColumns}
              stickyOffset={stickyChromeHeight}
              keyCustomers={isPostUseLane ? settings?.postUseKeyCustomers : undefined}
              resize={feedbackTableResize}
              customerVisitById={customerVisitById}
            />
        ) : (
          <CardGrid
            key={currentPeriodId || 'no-period'}
            items={filtered}
            onSelect={isPostUseLane ? undefined : selectFeedback}
            postUseMode={isPostUseLane}
          />
        )}
      </div>

      {/* 2026-11-09 拍板：用后即评 lane（原始数据/溯源/回访视图）不挂详情抽屉——原始数据行不可点击，
          溯源/回访有各自抽屉；工单 lane（!isCustomerVisitLane 的投诉/咨询视图）照常。
          2026-11-21 例外：建议回访/溯源清单视图（原工单编号跳转）需要工单详情抽屉。 */}
      {!isCustomerVisitLane && (!isPostUseLane || isPostUseCallbackView) ? (
        <FeedbackDrawer
          feedback={selected}
          onClose={requestCloseDrawer}
          onSavedClose={closeDrawer}
          onDirtyChange={onDrawerDirtyChange}
          customerVisitById={customerVisitById}
        />
      ) : null}

      <PostUseVisitDrawer
        record={isCustomerVisitLane ? selectedVisitRecord : null}
        open={isCustomerVisitLane && Boolean(selectedVisitRecord)}
        onClose={() => setSelectedVisitRecord(null)}
        onSaved={(item) => {
          setCustomerVisitRecords((prev) =>
            prev.map((row) => (row.id === item.id ? { ...row, ...item } : row)),
          )
          // 2026-11-19 优化建议单条生成也走 onSaved：同步抽屉数据源，
          // 否则"生成成功"后抽屉仍显示旧数据（同源判定纪律——列表/抽屉/计数同一实体）
          setSelectedVisitRecord((prev) =>
            prev && prev.id === item.id ? { ...prev, ...item } : prev,
          )
        }}
        onPendingCountChanged={() => void refreshVisitOptimizationPending()}
      />

      {!isCustomerVisitLane ? (
        <Modal
          title="导入分析结果"
          open={importAnalysisOpen}
          onCancel={() => setImportAnalysisOpen(false)}
          footer={null}
          width={720}
          destroyOnClose
        >
          <ImportAnalysisPanel inModal onImportComplete={() => setImportAnalysisOpen(false)} />
        </Modal>
      ) : null}

      {!isCustomerVisitLane && CUSTOMER_RESTORE_IMPORT_ENABLED ? (
        <Modal
          title="按工单号复原客户信息（临时）"
          open={importCustomerRestoreOpen}
          onCancel={() => setImportCustomerRestoreOpen(false)}
          footer={null}
          width={720}
          destroyOnClose
        >
          <ImportCustomerRestorePanel onImportComplete={() => setImportCustomerRestoreOpen(false)} />
        </Modal>
      ) : null}

      {!isCustomerVisitLane ? (
        <ComplaintCauseReviewAdminModal
          open={complaintCauseReviewOpen}
          onClose={() => setComplaintCauseReviewOpen(false)}
        />
      ) : null}

      <TaskHistoryPanel
        open={taskHistoryOpen}
        onClose={() => setTaskHistoryOpen(false)}
      />

      {isPostUseLane ? null : (
        <ExportDesensitizeModal
          open={exportDesensitizeOpen}
          recordCount={filtered.length}
          columnCount={getExportV3Headers().length}
          onCancel={() => setExportDesensitizeOpen(false)}
          onConfirm={(desensitizeOptions) => {
            setExportDesensitizeOpen(false)
            exportTicketAnalysisWithConfirm(filtered, {
              filePrefix: '反馈库',
              periodLabel: activePeriod?.label || '周期',
              totalInDb: periodCount,
              totalScopeLabel: '周期内',
              desensitizeOptions,
            })
          }}
        />
      )}
    </div>
  )
}

function CustomerVisitTable({ rows, onSelect, stickyOffset = 0, canDelete = false, onDelete, selectedRowKeys, onSelectedRowKeysChange, resize }) {
  /**
   * 表头吸顶偏移：与 FeedbackTable 同款机制——外层共享 sticky chrome
   *（Feedbacks.jsx stickyChromeRef）测量高度传入，滚动时表头贴在筛选条下方。
   * 布局一致性（11-09 排查拍板）：回访视图此前无表头吸顶，滚动时表头跟走，
   * 与工单/原始数据视图行为不一致。
   */
  const columns = useMemo(() => {
    // 2026-11-10 需求澄清（用户重申拍板）：列表列 = 导入模板列（与 POST_USE_CUSTOMER_VISIT_PRESET
    // 同源）+ 评估状态派生列；4 固定列 = 评估状态/数据月份/产品名称/客户名称（fixed left）；
    // 其他列按模板列序原样显示。推荐分析列（建议触发类型/7分以下分布/客户原话N/低分原因N/
    // 最近反馈时间/涉及渠道/建议回访原因）不属于模板列，从列表移除——导出 Excel 仍保留全量列。
    return [
      // 2026-11-05：个人标记"我的状态"列下线（visit: 前缀体系），改由评估字段派生的评估状态列
      {
        title: '评估状态',
        key: '__evaluationState',
        width: 92,
        fixed: 'left',
        render: (_, row) => {
          const record = row.__record
          const evaluation = String(record?.internalEvaluationDetail || record?.internalConclusion || '').trim()
          const state = record?.evaluationSubmitted ? '已评估' : evaluation ? '评估中' : '待评估'
          const color = state === '已评估' ? 'success' : state === '评估中' ? 'processing' : 'default'
          return <Tag color={color}>{state}</Tag>
        },
      },
      { title: '数据月份', dataIndex: '数据月份', width: 100, fixed: 'left' },
      // 2026-11-09 用户拍板：产品名称前置到数据月份后一列；评估状态/数据月份/产品名称/客户名称 4 列固定
      { title: '产品名称', dataIndex: '产品名称', width: 150, fixed: 'left', ellipsis: true },
      // 2026-11-10 拍板：截断列 hover 气泡显示完整（参考投诉咨询工单列表 Tooltip 形态）；
      // 客户编码主流 20 字符（E+19 位数字）→ 宽 220 保完整不截断
      {
        title: '客户名称',
        dataIndex: '客户名称',
        width: 150,
        fixed: 'left',
        ellipsis: true,
        render: (val) => (
          <Tooltip title={val || undefined} getPopupContainer={() => document.body}>
            <Typography.Text ellipsis>{val || '—'}</Typography.Text>
          </Tooltip>
        ),
      },
      // 2026-12-21 拍板：客户名称列排到客户反馈列前面（源码顺序与 4 个 fixed left 列的视觉顺序对齐）。
      // 行 hover 时文字变蓝（含截断省略号），进一步提示行可点击打开详情。
      // 变色锚在 td（feedback-hover-cell）：antd ellipsis 省略号用 td 自身 color 渲染，
      // 只染内层 span 会出"蓝字+灰省略号"割裂。
      { title: '客户反馈', dataIndex: '客户反馈', width: 260, ellipsis: true, className: 'feedback-hover-cell',
        render: (value) => value || '—' },
      // ↓ 以下按导入模板列序原样（客户编码/登录账号名称/相应投诉工单/回访结果/内部评估/备注/经办人）
      // 2026-11-10 拍板：集团名称列从列表与模板一并去掉；列宽优化（内容长列加宽/短列收窄）
      { title: '客户编码', dataIndex: '客户编码', width: 220 },
      {
        title: '登录账号名称',
        dataIndex: '登录账号名称',
        width: 120,
        ellipsis: true,
        render: (val) => (
          <Tooltip title={val || undefined} getPopupContainer={() => document.body}>
            <Typography.Text ellipsis>{val || '—'}</Typography.Text>
          </Tooltip>
        ),
      },
      { title: '相应投诉工单', dataIndex: '相应投诉工单', width: 150, ellipsis: true },
      { title: '回访结果', dataIndex: '回访结果', width: 260, ellipsis: true },
      { title: '内部评估', dataIndex: '内部评估', width: 260, ellipsis: true },
      { title: '备注', dataIndex: '备注', width: 170, ellipsis: true },
      { title: '经办人', dataIndex: '经办人', width: 100, ellipsis: true },
      // 2026-11-10 需求③（常驻，权限对齐产品部回溯）：行内单删（批量删除在工具条，双模式同 PostUseJiraTab）
      ...(canDelete && onDelete
        ? [{
            key: '__deleteAction',
            title: '操作',
            width: 56,
            fixed: 'right',
            render: (_v, row) => (
              <Popconfirm
                title="确定删除该记录？"
                description="将联动取消建议回访清单的已纳入标记并重置勾选。"
                onConfirm={(event) => {
                  event?.stopPropagation?.()
                  onDelete(row.__record || row)
                }}
                onCancel={(event) => event?.stopPropagation?.()}
              >
                <Button
                  type="link"
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={(event) => event.stopPropagation()}
                />
              </Popconfirm>
            ),
          }]
        : []),
    ]
  }, [])

  // 2026-11-10 列宽拖拽：resize 由页面层持有传入（父层持有、子层消费）；
  // 4 列 fixed:'left'（评估状态/数据月份/产品名称/客户名称）与操作列（key '__deleteAction'）
  // 由 isResizableColumn 自动排除手柄；decorateColumns 不传时零侵入（列原样）。
  const visitColumns = resize ? resize.decorateColumns(columns) : columns

  if (!rows.length) {
    return <Empty className="rounded-xl border border-ink-200 bg-white py-12" description="无匹配省代表回访记录" />
  }

  return (
    <Table
      size="small"
      // 行选择与删除需要稳定 key：用回访记录 id（buildPostUseCustomerVisitRows 已挂 __record）
      rowKey={(row) => row.__record?.id || `${row['数据月份']}-${row['客户名称']}-${row['产品名称']}`}
      dataSource={rows}
      columns={visitColumns}
      scroll={{ x: sumColumnsWidth(visitColumns) }}
      sticky={stickyOffset > 0 ? { offsetHeader: stickyOffset } : undefined}
      pagination={{ pageSize: 20, showTotal: paginationShowTotal }}
      rowSelection={canDelete ? {
        selectedRowKeys,
        onChange: (keys) => onSelectedRowKeysChange?.(keys),
      } : undefined}
      onRow={(row) => ({
        onClick: () => onSelect?.(row.__record || null),
        className: 'cursor-pointer',
      })}
    />
  )
}

function CardGrid({ items, onSelect, postUseMode = false }) {
  if (!items.length) {
    return <Empty className="rounded-xl border border-ink-200 bg-white py-12" description="无匹配反馈" />
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((fb) => {
        const isPostUse =
          postUseMode ||
          fb.dataSourceType === 'post_use_rating' ||
          recordSourceType(fb) === 'post_use_rating'
        if (isPostUse) {
          const channel =
            fb.channel === 'sms'
              ? '短信'
              : fb.channel === 'console'
                ? '控制台'
                : fb.channel || fb.sourceSubType || '用后即评'
          const score =
            fb.ratingScore != null && Number.isFinite(Number(fb.ratingScore))
              ? Number(fb.ratingScore)
              : null
          // 同源判定纪律（11-08 会诊 P2-1）：与同页 :847 筛选同向双读 product || productName，
          // 防止未来双值记录在「筛选分组」与「卡片展示」间漂移
          const product = fb.product || fb.productName || '—'
          const snippet = fb.rawText || fb.commentText || fb.lowScoreReason || '—'
          return (
            <div
              key={fb.id}
              className={onSelect ? 'page-card page-card-bordered cursor-pointer' : 'page-card page-card-bordered'}
              onClick={onSelect ? () => onSelect(fb) : undefined}
            >
              <div className="flex flex-wrap gap-1.5">
                <Tag color="blue">{channel}</Tag>
                {score != null ? <Tag color="gold">{score} 分</Tag> : null}
                <Tag>{DATA_SOURCE_LABELS.post_use_rating || '用后即评'}</Tag>
                {fb.journeyL1 ? <Tag color="blue">{fb.journeyL1}</Tag> : null}
              </div>
              <Typography.Paragraph className="!mb-0 !mt-2 line-clamp-2 text-sm font-medium">
                {product}
              </Typography.Paragraph>
              <Typography.Paragraph type="secondary" className="!mb-0 !mt-2 line-clamp-3 !text-xs">
                {snippet}
              </Typography.Paragraph>
              <Typography.Text type="secondary" className="mt-3 block text-[10px]">
                {fb.importMonth || '未知月份'} · {fb.customerName || fb.customerCode || '—'}
              </Typography.Text>
            </div>
          )
        }
        return (
        <div
          key={fb.id}
          className={onSelect ? 'page-card page-card-bordered cursor-pointer' : 'page-card page-card-bordered'}
          onClick={onSelect ? () => onSelect(fb) : undefined}
        >
          <div className="flex flex-wrap gap-1.5">
            <SentimentBadge record={fb} />
            <Tag>{DATA_SOURCE_LABELS[recordSourceType(fb)] || recordSourceType(fb)}</Tag>
            <Tag color="blue">{fb.requestScene || '未分类'}</Tag>
            <Tag>{fb.problemType || '未分类'}</Tag>
            {fb.journeyL1 && <Tag color="blue">{fb.journeyL1}</Tag>}
            {hasOpenTicketTodos(fb) ? <Tag color="orange">有待办</Tag> : null}
            {fb.listeningReviewed ? <Tag color="success">纳入听音</Tag> : null}
            {normalizeDiscussionStatus(fb.discussionStatus) === 'pending' ? <Tag color="processing">待讨论</Tag> : null}
            {normalizeDiscussionStatus(fb.discussionStatus) === 'done' ? <Tag color="success">已讨论</Tag> : null}
          </div>
          <Typography.Paragraph className="!mb-0 !mt-2 line-clamp-2 text-sm font-medium">
            {fb.problemSummary ? fb.problemSummary : fb.customerQuote ? <span>【原话】{fb.customerQuote}</span> : '—'}
          </Typography.Paragraph>
          {fb.journeyL2 && (
            <Typography.Text type="secondary" className="mt-1 block text-xs">
              {fb.journeyL2}
            </Typography.Text>
          )}
          <Typography.Paragraph type="secondary" className="!mb-0 !mt-2 line-clamp-2 !text-xs">
            {fb.solutionSummary || '—'}
          </Typography.Paragraph>
          {fb.optimizationSuggestion && (
            <Typography.Paragraph type="secondary" className="!mb-0 !mt-1 line-clamp-2 !text-xs">
              LLM：{fb.optimizationSuggestion}
            </Typography.Paragraph>
          )}
          {getEstablishedActionDisplay(fb) && (
            <Typography.Paragraph className="!mb-0 !mt-1 line-clamp-2 !text-xs">
              确立举措：{getEstablishedActionDisplay(fb)}
            </Typography.Paragraph>
          )}
          <Typography.Text type="secondary" className="mt-3 block text-[10px]">
            {fb.ticketId || '—'} · {fb.importMonth || '未知月份'} · {fb.product || '—'}
            {fb.productSpec && fb.productSpec !== fb.product ? ` / ${fb.productSpec}` : ''} ·{' '}
            {fb.resourcePool || '—'}
          </Typography.Text>
        </div>
        )
      })}
    </div>
  )
}
