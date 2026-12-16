import { DATA_SOURCE_LABELS, DATA_SOURCE_TYPES } from '../domain/enums.js'
import {
  DISSATISFIED_REASON_ANALYSIS_DIM_KEYS,
  SATISFACTION_CALLBACK_REPORT_COLUMNS,
} from '../domain/followUpSatisfaction.js'
import {
  EMPTY_FILTER_TOKEN,
  FOLLOW_UP_FILTER_OPTIONS,
  FOLLOW_UP_RESOLVED_FILTER_OPTIONS,
  PROBLEM_CAUSE_SOURCE_FILTER_OPTIONS,
} from './feedbackFilters.js'
import { MY_REVIEW_FILTER_OPTIONS } from '../domain/userTicketReview.js'
import { TICKET_LLM_FILTER_OPTIONS } from './ticketAnalysis/ticketAnalysisSources.js'
import {
  TODO_STATUS_FILTER_OPTIONS,
  LISTENING_REVIEWED_FILTER_OPTIONS,
  DISCUSSION_STATUS_FILTER_OPTIONS,
} from './feedbackFilters.js'
import {
  getPostUseChannelLabel,
  POST_USE_RATING_BAND_OPTIONS,
} from './postUseRating/libraryFilters.js'

/** @typedef {import('./feedbackFilters.js').FollowUpFilterValue} FollowUpFilterValue */
/** @typedef {import('./feedbackFilters.js').FollowUpResolvedFilterValue} FollowUpResolvedFilterValue */

/**
 * @typedef {Object} FeedbackFilterValues
 * @property {string[]} ticketIds
 * @property {string[]} customerNames
 * @property {string | null} ticketDateFrom
 * @property {string | null} ticketDateTo
 * @property {string} dataSource
 * @property {string} product
 * @property {string} problemType
 * @property {import('./feedbackFilters.js').ProblemCauseSourceFilterValue | ''} problemCauseSource
 * @property {string} complaintCauseL1
 * @property {string} journeyL1
 * @property {string} resourcePool
 * @property {string} requestScene
 * @property {string} ticketLlm
 * @property {FollowUpFilterValue | ''} followUp
 * @property {FollowUpResolvedFilterValue | ''} followUpResolved
 * @property {string} reasonDim
 * @property {import('../domain/userTicketReview.js').MyReviewFilterValue} myReview
 * @property {import('./feedbackFilters.js').TodoStatusFilterValue | ''} todoStatus
 * @property {import('./feedbackFilters.js').ListeningReviewedFilterValue} listeningReviewed
 * @property {import('./feedbackFilters.js').DiscussionStatusFilterValue} discussionStatus
 * @property {string} handlingKeyword
 * @property {string} ratingScore
 * @property {string} channel
 * @property {string} commentKeyword
 * @property {string} customProblemCategoryKeyword - 问题分类（自定义）关键字；空格/逗号分词任一命中（工单侧）
 * @property {'' | 'attention' | 'all'} postUseQuickScope
 * @property {'' | 'linked' | 'suggested' | 'none'} [generalization] G4-1 举一反三三态（已关联/被建议/均无；缺省=未启用）
 */

/** @typedef {keyof FeedbackFilterValues} FeedbackFilterKey */

export const FEEDBACK_FILTER_KEYS = /** @type {FeedbackFilterKey[]} */ ([
  'ticketIds',
  'customerNames',
  'handlingKeyword',
  'ticketDateFrom',
  'ticketDateTo',
  'dataSource',
  'product',
  'problemType',
  'problemCauseSource',
  'complaintCauseL1',
  'journeyL1',
  'resourcePool',
  'requestScene',
  'ticketLlm',
  'followUp',
  'followUpResolved',
  'reasonDim',
  'myReview',
  'todoStatus',
  'listeningReviewed',
  'discussionStatus',
  'ratingScore',
  'channel',
  'commentKeyword',
  'customProblemCategoryKeyword',
  'postUseQuickScope',
  'generalization',
])

/** G4-1 举一反三三态筛选选项（已关联/被建议/均无） */
export const GENERALIZATION_FILTER_OPTIONS = /** @type {const} */ ([
  { value: 'linked', label: '已关联' },
  { value: 'suggested', label: '被建议' },
  { value: 'none', label: '均无' },
])

/** @type {{ label: string; keys: FeedbackFilterKey[] }[]} */
export const FEEDBACK_FILTER_GROUPS = [
  {
    label: '用后即评',
    keys: ['ratingScore', 'channel', 'commentKeyword', 'product'],
  },
  {
    label: '工单',
    keys: ['ticketIds', 'customerNames', 'handlingKeyword', 'ticketDateFrom', 'dataSource'],
  },
  {
    label: '打标维度',
    keys: [
      'problemType',
      'customProblemCategoryKeyword',
      'problemCauseSource',
      'complaintCauseL1',
      'journeyL1',
      'resourcePool',
      'requestScene',
    ],
  },
  {
    label: '会议跟进',
    keys: ['todoStatus', 'listeningReviewed', 'discussionStatus'],
  },
  {
    label: '分析增强',
    keys: ['ticketLlm'],
  },
  {
    label: '回访满意度',
    keys: ['followUp', 'followUpResolved'],
  },
  {
    label: '我的复核',
    keys: ['myReview'],
  },
  {
    label: '举一反三',
    keys: ['generalization'],
  },
]

/** 用后即评 Tab 复合筛选（不含工单专属条件） */
export const FEEDBACK_POST_USE_COMPOSITE_KEYS = /** @type {FeedbackFilterKey[]} */ ([
  'ratingScore',
  'channel',
  'commentKeyword',
  'ticketIds',
  'customerNames',
  'ticketDateFrom',
  'problemType',
  'journeyL1',
  'resourcePool',
  'requestScene',
  'myReview',
])

/** 快捷筛选「重点关注」选项（原始数据视图顶部 Segmented 用，不走复合筛选 chip） */
export const POST_USE_QUICK_SCOPE_OPTIONS = /** @type {const} */ ([
  { label: '重点关注', value: 'attention' },
  { label: '显示全部', value: 'all' },
])

/** 投诉咨询 Tab 复合筛选（不含用后即评专用条件） */
export const FEEDBACK_TICKET_COMPOSITE_KEYS = /** @type {FeedbackFilterKey[]} */ ([
  'ticketIds',
  'customerNames',
  'handlingKeyword',
  'ticketDateFrom',
  'dataSource',
  'problemType',
  'complaintCauseL1',
  'journeyL1',
  'resourcePool',
  'requestScene',
  'ticketLlm',
  'followUp',
  'followUpResolved',
  'todoStatus',
  'listeningReviewed',
  'discussionStatus',
  'myReview',
  'problemCauseSource',
  'customProblemCategoryKeyword',
])

/** 省代表回访 Tab 复合筛选（2026-11-05：myReview 随个人标记体系下线移除） */
export const FEEDBACK_CUSTOMER_VISIT_COMPOSITE_KEYS = /** @type {FeedbackFilterKey[]} */ ([
  'customerNames',
  'product',
])

/** @type {Record<FeedbackFilterKey, string>} */
export const FEEDBACK_FILTER_LABELS = {
  ticketIds: '工单号',
  customerNames: '客户名称',
  handlingKeyword: '工单内容',
  ticketDateFrom: '工单日期',
  ticketDateTo: '工单日期',
  dataSource: '数据来源',
  product: '产品',
  problemType: '问题类型',
  problemCauseSource: '问题原因',
  complaintCauseL1: '投诉原因（终判）',
  journeyL1: '用户旅程',
  resourcePool: '资源池',
  requestScene: '请求场景',
  ticketLlm: 'LLM 增强进度',
  followUp: '回访',
  followUpResolved: '解决状态',
  reasonDim: '不满意原因',
  myReview: '我的处理状态',
  todoStatus: '会议待办',
  listeningReviewed: '是否纳入听音',
  discussionStatus: '讨论状态',
  ratingScore: '评分',
  channel: '渠道',
  commentKeyword: '原文',
  customProblemCategoryKeyword: '问题分类（自定义）',
  postUseQuickScope: '重点关注',
  generalization: '举一反三',
}

/** @returns {FeedbackFilterValues} */
export function createEmptyFeedbackFilters() {
  return {
    ticketIds: [],
    customerNames: [],
    ticketDateFrom: null,
    ticketDateTo: null,
    dataSource: '',
    product: '',
    problemType: '',
    problemCauseSource: '',
    complaintCauseL1: '',
    journeyL1: '',
    resourcePool: '',
    requestScene: '',
    ticketLlm: '',
    followUp: '',
    followUpResolved: '',
    reasonDim: '',
    myReview: '',
    todoStatus: '',
    listeningReviewed: '',
    discussionStatus: '',
    handlingKeyword: '',
    ratingScore: '',
    channel: '',
    commentKeyword: '',
    customProblemCategoryKeyword: '',
    postUseQuickScope: 'attention',
    generalization: '',
  }
}

/**
 * postUseQuickScope 默认 attention（重点关注），选 all 才算“变更”。
 * 不进复合筛选 chip（顶部 Segmented 独占展示），这里恒不活跃。
 */
export function isPostUseQuickScopeChipActive() {
  return false
}

/**
 * @param {FeedbackFilterValues} values
 * @param {FeedbackFilterKey} key
 */
export function isFeedbackFilterActive(values, key) {
  switch (key) {
    case 'ticketIds':
      return values.ticketIds.length > 0
    case 'customerNames':
      return values.customerNames.length > 0
    case 'ticketDateFrom':
    case 'ticketDateTo':
      return Boolean(values.ticketDateFrom || values.ticketDateTo)
    case 'followUp':
    case 'followUpResolved':
    case 'reasonDim':
    case 'dataSource':
    case 'product':
    case 'problemType':
    case 'complaintCauseL1':
    case 'journeyL1':
    case 'resourcePool':
    case 'requestScene':
    case 'ticketLlm':
    case 'myReview':
    case 'todoStatus':
    case 'listeningReviewed':
    case 'discussionStatus':
    case 'handlingKeyword':
    case 'ratingScore':
    case 'channel':
    case 'commentKeyword':
    case 'customProblemCategoryKeyword':
    case 'problemCauseSource':
      return Boolean(String(values[key] ?? '').trim())
    default:
      return false
  }
}

/**
 * @param {FeedbackFilterValues} values
 */
export function listActiveFeedbackFilterChipKeys(values) {
  /** @type {FeedbackFilterKey[]} */
  const keys = []
  if (isFeedbackFilterActive(values, 'ticketIds')) keys.push('ticketIds')
  if (isFeedbackFilterActive(values, 'customerNames')) keys.push('customerNames')
  if (isFeedbackFilterActive(values, 'handlingKeyword')) keys.push('handlingKeyword')
  if (isFeedbackFilterActive(values, 'commentKeyword')) keys.push('commentKeyword')
  if (isFeedbackFilterActive(values, 'customProblemCategoryKeyword')) keys.push('customProblemCategoryKeyword')
  if (isFeedbackFilterActive(values, 'ticketDateFrom')) keys.push('ticketDateFrom')
  if (values.dataSource) keys.push('dataSource')
  if (values.problemType) keys.push('problemType')
  if (values.problemCauseSource) keys.push('problemCauseSource')
  if (values.complaintCauseL1) keys.push('complaintCauseL1')
  if (values.journeyL1) keys.push('journeyL1')
  if (values.resourcePool) keys.push('resourcePool')
  if (values.requestScene) keys.push('requestScene')
  if (values.ticketLlm) keys.push('ticketLlm')
  if (values.followUp) keys.push('followUp')
  if (values.followUpResolved) keys.push('followUpResolved')
  if (values.myReview) keys.push('myReview')
  if (values.todoStatus) keys.push('todoStatus')
  if (values.listeningReviewed) keys.push('listeningReviewed')
  if (values.discussionStatus) keys.push('discussionStatus')
  if (values.ratingScore) keys.push('ratingScore')
  if (values.channel) keys.push('channel')
  return keys
}

/**
 * @param {FeedbackFilterValues} values
 */
export function countActiveFeedbackFilters(values) {
  return listActiveFeedbackFilterChipKeys(values).length
}

/** @type {number} */
export const FEEDBACK_FILTER_CHIP_VALUE_MAX_LEN = 16

/**
 * Chip 上单个长值截断，避免工单号把筛选条撑满。
 * @param {unknown} text
 * @param {number} [maxLen]
 */
export function truncateFeedbackFilterChipValue(text, maxLen = FEEDBACK_FILTER_CHIP_VALUE_MAX_LEN) {
  const value = String(text ?? '').trim()
  if (value.length <= maxLen) return value
  return `${value.slice(0, maxLen)}…`
}

/**
 * @param {FeedbackFilterKey} key
 * @param {FeedbackFilterValues} values
 */
export function formatFeedbackFilterChipLabel(key, values) {
  switch (key) {
    case 'ticketIds':
      return values.ticketIds.length === 1
        ? truncateFeedbackFilterChipValue(values.ticketIds[0])
        : `${values.ticketIds.length} 个`
    case 'customerNames':
      return values.customerNames.length === 1
        ? truncateFeedbackFilterChipValue(values.customerNames[0])
        : `${values.customerNames.length} 个`
    case 'handlingKeyword': {
      const keyword = String(values.handlingKeyword ?? '').trim()
      return keyword.length > 24 ? `${keyword.slice(0, 24)}…` : keyword
    }
    case 'commentKeyword': {
      const keyword = String(values.commentKeyword ?? '').trim()
      return keyword.length > 24 ? `${keyword.slice(0, 24)}…` : keyword
    }
    case 'customProblemCategoryKeyword': {
      const keyword = String(values.customProblemCategoryKeyword ?? '').trim()
      return keyword.length > 24 ? `${keyword.slice(0, 24)}…` : keyword
    }
    case 'ticketDateFrom': {
      const from = values.ticketDateFrom || '…'
      const to = values.ticketDateTo || '…'
      return `${from} ~ ${to}`
    }
    case 'dataSource':
      return DATA_SOURCE_LABELS[values.dataSource] || values.dataSource
    case 'problemType':
      return values.problemType === EMPTY_FILTER_TOKEN ? '未分类' : values.problemType
    case 'requestScene':
      return values.requestScene === EMPTY_FILTER_TOKEN ? '未分类' : values.requestScene
    case 'problemCauseSource':
      return (
        PROBLEM_CAUSE_SOURCE_FILTER_OPTIONS.find((item) => item.value === values.problemCauseSource)?.label ||
        values.problemCauseSource
      )
    case 'ticketLlm':
      return TICKET_LLM_FILTER_OPTIONS.find((item) => item.value === values.ticketLlm)?.label || values.ticketLlm
    case 'followUp':
      return FOLLOW_UP_FILTER_OPTIONS.find((item) => item.value === values.followUp)?.label || values.followUp
    case 'followUpResolved':
      return (
        FOLLOW_UP_RESOLVED_FILTER_OPTIONS.find((item) => item.value === values.followUpResolved)?.label ||
        values.followUpResolved
      )
    case 'reasonDim':
      return REASON_DIM_OPTIONS.find((item) => item.value === values.reasonDim)?.label || values.reasonDim
    case 'myReview':
      return MY_REVIEW_FILTER_OPTIONS.find((item) => item.value === values.myReview)?.label || values.myReview
    case 'todoStatus':
      return (
        TODO_STATUS_FILTER_OPTIONS.find((item) => item.value === values.todoStatus)?.label ||
        values.todoStatus
      )
    case 'listeningReviewed':
      return (
        LISTENING_REVIEWED_FILTER_OPTIONS.find((item) => item.value === values.listeningReviewed)?.label ||
        values.listeningReviewed
      )
    case 'discussionStatus':
      return (
        DISCUSSION_STATUS_FILTER_OPTIONS.find((item) => item.value === values.discussionStatus)?.label ||
        values.discussionStatus
      )
    case 'ratingScore':
      return (
        POST_USE_RATING_BAND_OPTIONS.find((item) => item.value === values.ratingScore)?.label ||
        (values.ratingScore === EMPTY_FILTER_TOKEN ? '未评分' : `${values.ratingScore} 分`)
      )
    case 'postUseQuickScope':
      return (
        POST_USE_QUICK_SCOPE_OPTIONS.find((item) => item.value === values.postUseQuickScope)?.label ||
        values.postUseQuickScope
      )
    case 'channel':
      return getPostUseChannelLabel(values.channel)
    default:
      return String(values[key] ?? '')
  }
}

/** @type {{ label: string; value: string }[]} */
export const REASON_DIM_OPTIONS = DISSATISFIED_REASON_ANALYSIS_DIM_KEYS.map((key) => ({
  value: key,
  label: SATISFACTION_CALLBACK_REPORT_COLUMNS[key],
}))

/**
 * @param {FeedbackFilterKey} key
 * @param {FeedbackFilterValues} values
 * @param {{ showComplaintCause?: boolean; hasProduct?: boolean; followUpActive?: boolean }} [ctx]
 */
export function isFeedbackFilterAddDisabled(key, values, ctx = {}) {
  if (isFeedbackFilterActive(values, key)) return true
  if (key === 'complaintCauseL1' && ctx.showComplaintCause === false) return true
  if (key === 'followUpResolved' && (!values.followUp || values.followUp === 'none')) return true
  if (key === 'ticketDateTo') return true
  return false
}

/**
 * @param {FeedbackFilterKey} key
 * @param {FeedbackFilterValues} values
 * @param {{ showComplaintCause?: boolean; followUpActive?: boolean }} [ctx]
 * @returns {string | undefined}
 */
export function getFeedbackFilterAddDisabledReason(key, values, ctx = {}) {
  if (isFeedbackFilterActive(values, key)) return '已添加该筛选条件'
  if (key === 'complaintCauseL1' && ctx.showComplaintCause === false) {
    return '请先选择数据来源「投诉工单」，或清空来源筛选'
  }
  if (key === 'followUpResolved' && (!values.followUp || values.followUp === 'none')) {
    return '请先选择「回访」筛选条件'
  }
  if (key === 'ticketDateTo') return '请使用「工单日期」设置范围'
  return undefined
}

/**
 * @param {FeedbackFilterKey} key
 */
export function normalizeFeedbackFilterEditorKey(key) {
  if (key === 'ticketDateTo') return 'ticketDateFrom'
  return key
}

/**
 * @param {FeedbackFilterKey} key
 * @param {Partial<FeedbackFilterValues>} patch
 * @param {FeedbackFilterValues} current
 * @returns {FeedbackFilterValues}
 */
export function applyFeedbackFilterPatch(key, patch, current) {
  const next = { ...current, ...patch }
  if (key === 'dataSource' && patch.dataSource && patch.dataSource !== 'complaint_ticket') {
    next.complaintCauseL1 = ''
  }
  if (key === 'product' && 'product' in patch) {
    next.resourcePool = ''
    next.journeyL1 = ''
  }
  if (key === 'followUp' && patch.followUp && (patch.followUp === 'none' || !patch.followUp)) {
    next.followUpResolved = ''
    next.reasonDim = ''
  }
  return next
}

/**
 * @param {FeedbackFilterKey} key
 * @param {FeedbackFilterValues} current
 * @returns {FeedbackFilterValues}
 */
export function clearFeedbackFilterKey(key, current) {
  /** @type {Partial<FeedbackFilterValues>} */
  const patch = {}
  switch (key) {
    case 'ticketIds':
      patch.ticketIds = []
      break
    case 'customerNames':
      patch.customerNames = []
      break
    case 'ticketDateFrom':
      patch.ticketDateFrom = null
      patch.ticketDateTo = null
      break
    case 'ticketDateTo':
      patch.ticketDateTo = null
      break
    default:
      patch[key] = ''
      break
  }
  return applyFeedbackFilterPatch(key, patch, current)
}

/** @returns {FeedbackFilterValues} */
export function clearAllFeedbackFilters() {
  return createEmptyFeedbackFilters()
}

/**
 * @param {FeedbackFilterValues} filters
 * @returns {Record<string, string>}
 */
export function feedbackFiltersToUrlPatch(filters) {
  return {
    product: filters.product,
    problemType: filters.problemType,
    problemCauseSource: filters.problemCauseSource,
    complaintCauseL1: filters.complaintCauseL1,
    journeyL1: filters.journeyL1,
    requestScene: filters.requestScene,
    source: filters.dataSource,
    followUp: filters.followUp,
    followUpResolved: filters.followUpResolved,
    reasonDim: filters.reasonDim,
    ticketDateFrom: filters.ticketDateFrom || '',
    ticketDateTo: filters.ticketDateTo || '',
    ticketIds: filters.ticketIds.length ? filters.ticketIds.join(',') : '',
    customerNames: filters.customerNames.length ? filters.customerNames.join(',') : '',
    handlingKeyword: filters.handlingKeyword,
    ratingScore: filters.ratingScore,
    channel: filters.channel,
    commentKeyword: filters.commentKeyword,
    customProblemCategoryKeyword: filters.customProblemCategoryKeyword,
    myReview: filters.myReview,
    todoStatus: filters.todoStatus,
    listeningReviewed: filters.listeningReviewed,
    discussionStatus: filters.discussionStatus,
    postUseQuickScope: filters.postUseQuickScope === 'all' ? 'all' : '',
  }
}

/**
 * @param {Partial<FeedbackFilterValues>} parsed
 * @returns {FeedbackFilterValues}
 */
export function feedbackFiltersFromParsed(parsed) {
  return {
    ...createEmptyFeedbackFilters(),
    ...parsed,
    ticketIds: parsed.ticketIds || [],
    customerNames: parsed.customerNames || [],
  }
}

/**
 * 按 Tab 保留允许的筛选键；产品始终保留（条外范围开关）。
 * postUseQuickScope 不随 keys 白名单丢弃（用后即评视图切换时保持选中态）。
 * @param {FeedbackFilterValues} filters
 * @param {FeedbackFilterKey[]} keys
 * @param {Partial<FeedbackFilterValues>} [extras]
 * @returns {FeedbackFilterValues}
 */
export function restrictFeedbackFiltersToKeys(filters, keys, extras = {}) {
  const next = createEmptyFeedbackFilters()
  next.product = filters.product || ''
  next.postUseQuickScope = filters.postUseQuickScope || 'attention'
  for (const key of keys) {
    if (key === 'ticketDateTo') continue
    /** @type {any} */ (next)[key] = /** @type {any} */ (filters)[key]
  }
  if (keys.includes('ticketDateFrom')) {
    next.ticketDateTo = filters.ticketDateTo
  }
  return { ...next, ...extras }
}
