import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import {
  Alert,
  Button,
  Cascader,
  Collapse,
  Checkbox,
  Descriptions,
  Divider,
  Drawer,
  Form,
  Input,
  Modal,
  message,
  Select,
  Switch,
  Tag,
  Tooltip,
  Typography } from 'antd'
import { ExpandOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { TICKET_DETAIL_DRAWER_WIDTH } from '../constants/appLayout.js'
import { useAuth } from '../context/AuthContext.jsx'
import { useFeedbacks } from '../context/FeedbackContext.jsx'
import DeleteTicketConfirmModal from './DeleteTicketConfirmModal.jsx'
import { useUserTicketReviews } from '../context/UserTicketReviewContext.jsx'
import { useSharedBackgroundTaskBlock } from '../hooks/useSharedBackgroundTaskBlock.js'
import { RETAG_DETAIL_IN_PROGRESS_TIP } from '../lib/retagSession.js'
import { formatManualTagFieldsHint } from '../lib/manualTagFields.js'
import {
  getDisplayCustomerRequest,
  getDisplayPainPoint } from '../lib/ticketAnalysis/ticketAnalysisSources.js'
import { getSentimentDisplayLabel } from '../lib/sentiment.js'
import { TAG_UNRECOGNIZED } from '../lib/ticketAnalysis/tagLabels.js'
import { normalizeSentiment, normalizeUrgencyLevel, SENTIMENT_LABELS } from '../lib/sentiment.js'
import { getTaxonomyForRecord } from '../lib/productTaxonomy.js'
import { mapTaxonomySelectOptions, resolveTagDefinition } from '../lib/tagDefinitions.js'
import {
  AutoOptimizationSourceTag,
  AutoRootCauseTag,
  CustomerRequestSourceTag,
  JourneySourceTag,
  PainPointSourceTag,
  RuleManualDimensionSourceTag } from './tags/TicketAnalysisSourceTag.jsx'
import { renderDefinitionSelectOption } from './tags/DefinitionSelectOption.jsx'
import { themesFromJourney } from '../lib/applyThemes.js'
import { DATA_SOURCE_LABELS } from '../domain/enums.js'
import {
  isPostUseRatingLibraryRecord } from '../domain/postUseRatingImport.js'
import { getCatalogProducts } from '../lib/productCatalogLoader.js'
import { resolvePostUseRatingProduct } from '../lib/productCatalog/postUseRatingProducts.js'
import {
  classifyPostUseJourney,
  isLegacyPostUseKeywordJourney,
  needsPostUseJourney,
} from '../lib/postUseRating/enrichPostUseJourney.js'
import { resolveCustomerVisit } from '../lib/postUseRating/visitRecords.js'
import {
  extractHandlingOriginalTextForRecord } from '../lib/taggingText.js'
import {
  buildCustomerRequestSavePatch,
  buildPainPointSavePatch,
  CUSTOMER_REQUEST_MANUAL_MAX_LENGTH,
  getCustomerRequestDraftDisplay,
  getPainPointDraftDisplay,
  normalizeManualCustomerRequest,
  normalizeManualPainPoint,
  PAIN_POINT_MANUAL_MAX_LENGTH } from '../domain/ticketAnalysisManualFields.js'
import {
  getActionScheduleDisplay } from '../domain/actionSchedule.js'
import {
  getEstablishedActionDisplay,
  getEstablishedActionDetailDisplay } from '../domain/establishedAction.js'
import EstablishedActionFields, {
  getActionItemDisplayScheduleAt } from './actions/EstablishedActionFields.jsx'
import { persistEstablishedActionForTicket, syncFirstTicketSnapshotsForRecord, syncLinkedTicketsForActionIds } from '../lib/establishedActionPersist.js'
import ObservationCard from './observation/ObservationCard.jsx'
import GeneralizationCard from './generalization/GeneralizationCard.jsx'
import { getActionItem } from '../lib/actionItemClient.js'
import {
  buildDetailOptimizationSavePatch,
  DETAIL_OPTIMIZATION_TEXT_MAX_LENGTH,
  hasDetailOptimizationContent } from '../domain/detailOptimizationFields.js'
import {
  EMPTY_COMPLAINT_CAUSE_LABEL,
  getComplaintCauseL1Final,
  isComplaintTicket } from '../domain/complaintCause.js'
import {
  CUSTOM_PROBLEM_CATEGORY_MAX_LENGTH,
  normalizeCustomProblemCategory,
} from '../domain/customProblemCategory.js'
import {
  COMPLAINT_CAUSE_REVIEW_REASON_MAX_LENGTH,
  clearComplaintCauseReviewFields,
  getComplaintCauseReviewDraftDisplay,
  isCompleteComplaintCauseReview,
  isComplaintCauseReviewManuallyMaintained,
  normalizeComplaintCauseReviewInput,
  shouldIncludeComplaintCauseReviewInSave } from '../domain/complaintCauseReview.js'
import { getComplaintCauseCascaderOptions } from '../domain/complaintCauseTaxonomy.js'
import { isFollowUpEnrichableRecord } from '../lib/feedbackFilters.js'
import {
  getFollowUpDissatisfiedReasonsDisplay,
  getFollowUpSatisfactionDisplay } from '../lib/ticketDetailDisplay.js'
import {
  getAutoRootCauseDisplay,
  getRootCauseReviewDraftDisplay,
  getRootCauseReviewEditorHint,
  getRootCauseReviewEditorPlaceholder,
  getRootCauseReviewImportSuggestion,
  isRootCauseReviewManuallyMaintained,
  normalizeRootCauseReviewInput,
  ROOT_CAUSE_REVIEW_MAX_LENGTH,
  shouldIncludeRootCauseReviewInSave } from '../domain/rootCauseReview.js'
import RecordConflictModal from './RecordConflictModal.jsx'
import { getRecordRevision, toRecordConflictError } from '../domain/recordRevision.js'
import { shouldShowRemoteRecordStale } from '../domain/recordRemoteStale.js'
import { formatBackgroundTaskProgressLine } from '../domain/backgroundTaskLock.js'
import { formatRecordUpdatedByLine } from '../lib/recordConflictDiff.js'
import { areFeedbackDrawerFormSnapshotsEqual } from '../domain/feedbackDrawerDirty.js'
import { normalizeDiscussionStatus } from '../domain/discussionStatus.js'
import {
  applyTicketTodoAssigneeScalars,
  applyTicketTodoResolutionToItem,
  buildTicketTodoSavePatch,
  createEmptyTicketTodoItem,
  formatTicketTodoAssigneeLabel,
  getTicketTodoDraftItems,
  getTicketTodoResolution,
  isTicketTodoOpen,
  markOpenTicketTodosConvertedWhenEstablishingAction,
  normalizeTicketTodoAssignees,
  normalizeTicketTodoIncoming,
  normalizeTicketTodoLinkedTicketIds,
  TICKET_TODO_MANUAL_RESOLUTION_SELECT_OPTIONS,
  TICKET_TODO_RESOLUTION_SELECT_OPTIONS,
  TICKET_TODO_TEXT_MAX_LENGTH } from '../domain/ticketTodo.js'
import TicketTodoStatusTag from './tags/TicketTodoStatusTag.jsx'
import TicketTodoSelect from './TicketTodoSelect.jsx'
import {
  persistEstablishedActionOnLinkedTickets,
  persistTicketTodoLinkChange,
  syncTicketTodoIncoming } from '../lib/ticketTodoIncomingSync.js'
import { apiFetch } from '../lib/apiClient.js'
import { buildUserOption, userOptionFilterOption } from '../lib/userSelectOptions.js'
import { copyTextToClipboard } from '../lib/clipboard.js'
import { getSourceColumnValue } from '../lib/sourceColumns.js'
import ActionCopyIcon from './common/ActionCopyIcon.jsx'
import {
  countHandlingKeywordHitsInGroup,
  defaultExpandedPhaseIds,
  estimateHandlingPreviewLineCount,
  groupHandlingOriginalByPhase,
  mergeHighlightRanges,
  phaseIdsMatchingKeyword,
  segmentHandlingOriginalText,
  shouldUseStructuredHandlingDisplay,
  splitTextWithManualHighlights } from '../lib/handlingOriginalDisplay.js'
import { randomId } from '../lib/randomId.js'

const RETAG_DEFAULT_TIP =
  '按当前规则与大模型重新分析本工单，将覆盖：四维标签、客户请求内容、需求痛点、根因排查（自动生成）与优化建议（自动生成）。其他不修改。'

const SAVE_DETAIL_TIP =
  '将当前编辑内容写入本工单，已修改维度将标记为「人工维护」，后续单条/批量重新打标默认保留，不会被自动覆盖。'

const HANDLING_ORIGINAL_TEXT_MODAL_MAX_WIDTH = 1280
/** 原文预览：每行约 52 个全角字符（13px 字号 × 720px 抽屉宽估算） */
const HANDLING_PREVIEW_CHARS_PER_LINE = 52
/** 处理意见预览：最多展示 5 行，超出截断、全文走「放大查看」弹窗（不做就地展开） */
const HANDLING_PREVIEW_MAX_LINES = 5
/** 评价原文预览：最多展示 6 行（Tailwind 核心 line-clamp 上限），超出截断、全文走「放大查看」弹窗 */
const RATING_PREVIEW_MAX_LINES = 6
const HANDLING_ORIGINAL_TEXT_MODAL_Z_INDEX = 1100
const HANDLING_ORIGINAL_TEXT_MODAL_BODY_MAX_HEIGHT = '78vh'
const HANDLING_PLAIN_GROUP_ID = 'plain'

/**
 * @typedef {{ id: string; groupId: string; itemIndex: number; start: number; end: number }} ManualHighlightRange
 * @typedef {{ groupId: string; itemIndex: number; start: number; end: number }} HandlingHighlightSpan
 * @typedef {{ spans: HandlingHighlightSpan[]; text: string } | null} HandlingTextSelection
 */

/**
 * @param {string} text
 * @param {string} keyword
 * @param {string} [keyPrefix]
 * @returns {import('react').ReactNode}
 */
function highlightHandlingKeyword(text, keyword, keyPrefix = 'k') {
  const value = String(text ?? '')
  const needle = String(keyword ?? '').trim()
  if (!value || !needle) return value
  const lower = value.toLowerCase()
  const needleLower = needle.toLowerCase()
  /** @type {import('react').ReactNode[]} */
  const parts = []
  let start = 0
  let index = lower.indexOf(needleLower)
  let key = 0
  while (index !== -1) {
    if (index > start) parts.push(value.slice(start, index))
    parts.push(
      <mark key={`${keyPrefix}-${key}`} className="rounded-sm bg-amber-200 px-0.5 text-ink-900">
        {value.slice(index, index + needle.length)}
      </mark>,
    )
    key += 1
    start = index + needle.length
    index = lower.indexOf(needleLower, start)
  }
  if (start < value.length) parts.push(value.slice(start))
  return parts.length ? parts : value
}

/**
 * @param {string} text
 * @param {string} keyword
 * @param {{ start: number; end: number }[]} manualRanges
 * @returns {import('react').ReactNode}
 */
function renderHandlingTextWithHighlights(text, keyword, manualRanges) {
  const slices = splitTextWithManualHighlights(text, manualRanges)
  if (slices.length === 1 && !slices[0].manual) {
    return highlightHandlingKeyword(slices[0].text, keyword)
  }
  return slices.map((slice, index) => {
    const inner = highlightHandlingKeyword(slice.text, keyword, `s${index}`)
    if (!slice.manual) return <span key={`slice-${index}`}>{inner}</span>
    return (
      <mark key={`slice-${index}`} className="rounded-sm bg-yellow-200 px-0.5 text-ink-900">
        {inner}
      </mark>
    )
  })
}

/**
 * @param {Node | null | undefined} node
 * @param {Element} root
 */
function offsetWithinElement(root, node, offset) {
  if (!node || !(root === node || root.contains(node))) return null
  try {
    const probe = document.createRange()
    probe.selectNodeContents(root)
    probe.setEnd(node, offset)
    return probe.toString().length
  } catch {
    return null
  }
}

/**
 * @param {Element} host
 * @returns {HandlingHighlightSpan | null}
 */
function highlightSpanFromHost(host, start, end) {
  if (start == null || end == null || end <= start) return null
  const groupId = String(host.getAttribute('data-handling-group-id') || '')
  const itemIndex = Number(host.getAttribute('data-handling-item-index'))
  if (!groupId || Number.isNaN(itemIndex) || itemIndex < 0) return null
  return { groupId, itemIndex, start, end }
}

/**
 * @param {Element} root
 * @param {Range} range
 * @returns {Element[]}
 */
function handlingHostsIntersectingRange(root, range) {
  return [...root.querySelectorAll('[data-handling-group-id][data-handling-item-index]')].filter(
    (host) => {
      try {
        return range.intersectsNode(host)
      } catch {
        return false
      }
    },
  )
}

/**
 * @param {Element} host
 * @param {Range} range
 * @param {boolean} isFirst
 * @param {boolean} isLast
 * @returns {{ start: number; end: number } | null}
 */
function selectionOffsetsInHost(host, range, isFirst, isLast) {
  const fullEnd = host.textContent?.length || 0
  if (!fullEnd) return null

  let start = 0
  let end = fullEnd

  if (isFirst && (host === range.startContainer || host.contains(range.startContainer))) {
    const offset = offsetWithinElement(host, range.startContainer, range.startOffset)
    if (offset == null) return null
    start = offset
  }
  if (isLast && (host === range.endContainer || host.contains(range.endContainer))) {
    const offset = offsetWithinElement(host, range.endContainer, range.endOffset)
    if (offset == null) return null
    end = offset
  }

  if (end <= start) return null
  return { start, end }
}

/**
 * 读取左侧原文选区；同一段落或多段/跨行选中均可得到可高亮的 spans。
 *
 * @param {ParentNode | null | undefined} scope
 * @returns {HandlingTextSelection}
 */
function readHandlingTextSelection(scope) {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const selectedText = selection.toString()
  if (!selectedText.trim()) return null
  const range = selection.getRangeAt(0)
  if (scope && (!scope.contains(range.startContainer) || !scope.contains(range.endContainer))) {
    return null
  }

  const root =
    scope instanceof Element
      ? scope
      : range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
        ? /** @type {Element} */ (range.commonAncestorContainer)
        : range.commonAncestorContainer.parentElement
  if (!root) return { spans: [], text: selectedText }

  const hosts = handlingHostsIntersectingRange(root, range)
  /** @type {HandlingHighlightSpan[]} */
  const spans = []
  hosts.forEach((host, index) => {
    const offsets = selectionOffsetsInHost(host, range, index === 0, index === hosts.length - 1)
    if (!offsets) return
    const span = highlightSpanFromHost(host, offsets.start, offsets.end)
    if (span) spans.push(span)
  })

  return { spans, text: selectedText }
}

/**
 * @param {{
 *   item: import('../lib/handlingOriginalDisplay.js').HandlingOriginalSegment
 *   keyword: string
 *   index: number
 *   groupId: string
 *   manualRanges: { start: number; end: number }[]
 * }} props
 */
function HandlingOriginalSegmentBlock({ item, keyword, index, groupId, manualRanges }) {
  const bodyProps = {
    'data-handling-group-id': groupId,
    'data-handling-item-index': String(index) }
  if (item.kind === 'field') {
    return (
      <div className="space-y-1">
        <Typography.Text type="secondary" className="block text-xs">
          {highlightHandlingKeyword(item.label || '', keyword)}
        </Typography.Text>
        <Typography.Paragraph
          className="!mb-0 whitespace-pre-wrap"
          {...bodyProps}
        >
          {renderHandlingTextWithHighlights(item.text, keyword, manualRanges)}
        </Typography.Paragraph>
      </div>
    )
  }
  return (
    <Typography.Paragraph className="!mb-0 whitespace-pre-wrap" {...bodyProps}>
      {renderHandlingTextWithHighlights(item.text, keyword, manualRanges)}
    </Typography.Paragraph>
  )
}

const TICKET_DETAIL_SECTIONS = [
  { id: 'ticket-detail-content', label: '工单内容' },
  { id: 'ticket-detail-analysis', label: '工单分析' },
  { id: 'ticket-detail-classification', label: '工单分类' },
]

const RATING_DETAIL_SECTIONS = [
  { id: 'rating-detail-content', label: '评价内容' },
  { id: 'rating-detail-analysis', label: '评价分析' },
  { id: 'rating-detail-classification', label: '评价分类' },
]

function scrollToTicketDetailSection(sectionId) {
  document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function TicketDetailSectionNav({ postUse = false }) {
  const sections = postUse ? RATING_DETAIL_SECTIONS : TICKET_DETAIL_SECTIONS
  return (
    <nav
      aria-label={postUse ? '评价详情分区导航' : '工单详情分区导航'}
      className="flex min-w-0 flex-wrap items-center justify-center gap-x-1"
    >
      {sections.map((section, index) => (
        <span key={section.id} className="inline-flex items-center">
          {index > 0 ? (
            <Typography.Text type="secondary" className="mx-1 text-xs">
              |
            </Typography.Text>
          ) : null}
          <Button
            type="link"
            size="small"
            className="!h-auto !px-0 !py-0 text-sm font-normal"
            onClick={() => scrollToTicketDetailSection(section.id)}
          >
            {section.label}
          </Button>
        </span>
      ))}
    </nav>
  )
}

/**
 * @param {{
 *   open: boolean
 *   onClose: () => void
 *   ticketId: string
 *   text: string
 * }} props
 */
function HandlingOriginalTextModal({
  open,
  onClose,
  ticketId,
  text }) {
  const bodyScrollRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  const leftPaneRef = useRef(/** @type {HTMLDivElement | null} */ (null))
  const [locateKeyword, setLocateKeyword] = useState('')
  const [expandedIds, setExpandedIds] = useState(/** @type {string[]} */ ([]))
  const [locateHint, setLocateHint] = useState(/** @type {string | null} */ (null))
  const [highlights, setHighlights] = useState(/** @type {ManualHighlightRange[]} */ ([]))
  const [excerpt, setExcerpt] = useState('')
  const [activeSelection, setActiveSelection] = useState(/** @type {HandlingTextSelection} */ (null))
  const [selectionBubble, setSelectionBubble] = useState(
    /** @type {{ top: number; left: number } | null} */ (null),
  )
  const copyHostRef = useRef(/** @type {HTMLDivElement | null} */ (null))

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(text, { container: copyHostRef.current })
    if (ok) message.success('已复制全文')
    else message.error('复制失败，请手动选择复制')
  }

  const segments = useMemo(() => segmentHandlingOriginalText(text), [text])
  const structured = shouldUseStructuredHandlingDisplay(segments)
  const groups = useMemo(
    () => (structured ? groupHandlingOriginalByPhase(segments) : []),
    [structured, segments],
  )

  useEffect(() => {
    if (!open) return
    setLocateKeyword('')
    setLocateHint(null)
    setHighlights([])
    setExcerpt('')
    setActiveSelection(null)
    setSelectionBubble(null)
    setExpandedIds(defaultExpandedPhaseIds(groups))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- groups derived from text
  }, [open, text])

  useEffect(() => {
    if (!open) return
    const scroller = bodyScrollRef.current
    const hideBubble = () => setSelectionBubble(null)
    scroller?.addEventListener('scroll', hideBubble, { passive: true })
    window.addEventListener('scroll', hideBubble, true)
    return () => {
      scroller?.removeEventListener('scroll', hideBubble)
      window.removeEventListener('scroll', hideBubble, true)
    }
  }, [open])

  const hitCountById = useMemo(() => {
    /** @type {Record<string, number>} */
    const map = {}
    const needle = locateKeyword.trim()
    if (!needle) return map
    for (const group of groups) {
      map[group.id] = countHandlingKeywordHitsInGroup(group, needle)
    }
    return map
  }, [groups, locateKeyword])

  const rangesByItemKey = useMemo(() => {
    /** @type {Record<string, { start: number; end: number }[]>} */
    const map = {}
    for (const item of highlights) {
      const key = `${item.groupId}:${item.itemIndex}`
      if (!map[key]) map[key] = []
      map[key].push({ start: item.start, end: item.end })
    }
    for (const key of Object.keys(map)) {
      map[key] = mergeHighlightRanges(map[key])
    }
    return map
  }, [highlights])

  const canHighlight = Boolean(activeSelection?.spans?.length)
  const canAddExcerpt = Boolean(activeSelection?.text?.trim())

  const clearSelectionUi = useCallback(() => {
    setActiveSelection(null)
    setSelectionBubble(null)
    window.getSelection()?.removeAllRanges()
  }, [])

  const captureSelection = useCallback(() => {
    const selection = readHandlingTextSelection(leftPaneRef.current)
    setActiveSelection(selection)
    if (!selection?.text?.trim()) {
      setSelectionBubble(null)
      return
    }
    const range = window.getSelection()?.rangeCount
      ? window.getSelection()?.getRangeAt(0)
      : null
    const rect = range?.getBoundingClientRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      setSelectionBubble(null)
      return
    }
    const bubbleWidth = 280
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - bubbleWidth / 2),
      window.innerWidth - bubbleWidth - 8,
    )
    const top = Math.min(rect.bottom + 8, window.innerHeight - 48)
    setSelectionBubble({ top, left })
  }, [])

  const jumpToPhase = useCallback((phaseId) => {
    setExpandedIds((prev) => (prev.includes(phaseId) ? prev : [...prev, phaseId]))
    window.requestAnimationFrame(() => {
      bodyScrollRef.current
        ?.querySelector(`[data-handling-phase-id="${phaseId}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }, [])

  const applyLocate = useCallback(() => {
    const needle = locateKeyword.trim()
    if (!needle) {
      setLocateHint(null)
      setExpandedIds(defaultExpandedPhaseIds(groups))
      return
    }
    const matched = phaseIdsMatchingKeyword(groups, needle)
    if (!matched.length) {
      setLocateHint('无匹配')
      return
    }
    setLocateHint(null)
    setExpandedIds((prev) => [...new Set([...prev, ...matched])])
    window.requestAnimationFrame(() => {
      bodyScrollRef.current
        ?.querySelector(`[data-handling-phase-id="${matched[0]}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }, [groups, locateKeyword])

  const appendHighlightSpans = useCallback((spans) => {
    if (!spans?.length) return
    setHighlights((prev) => [
      ...prev,
      ...spans.map((span) => ({
        id: randomId(),
        groupId: span.groupId,
        itemIndex: span.itemIndex,
        start: span.start,
        end: span.end })),
    ])
  }, [])

  const handleAddHighlight = useCallback(() => {
    const selection = readHandlingTextSelection(leftPaneRef.current) || activeSelection
    if (!selection?.spans?.length) {
      message.warning('请先在左侧选中文本')
      return
    }
    appendHighlightSpans(selection.spans)
    clearSelectionUi()
  }, [activeSelection, appendHighlightSpans, clearSelectionUi])

  const handleAddExcerpt = useCallback(() => {
    const selection = readHandlingTextSelection(leftPaneRef.current) || activeSelection
    const snippet = selection?.text?.trim()
    if (!snippet) {
      message.warning('请先选中要摘录的文本')
      return
    }
    setExcerpt((prev) => (prev.trim() ? `${prev.trim()}\n\n${snippet}` : snippet))
    clearSelectionUi()
    message.success('已加入摘录')
  }, [activeSelection, clearSelectionUi])

  const handleHighlightAndExcerpt = useCallback(() => {
    const selection = readHandlingTextSelection(leftPaneRef.current) || activeSelection
    const snippet = selection?.text?.trim()
    if (!snippet) {
      message.warning('请先选中文本')
      return
    }
    const canMark = Boolean(selection?.spans?.length)
    if (canMark && selection) {
      appendHighlightSpans(selection.spans)
    }
    setExcerpt((prev) => (prev.trim() ? `${prev.trim()}\n\n${snippet}` : snippet))
    clearSelectionUi()
    message.success(canMark ? '已高亮并加入摘录' : '已加入摘录')
  }, [activeSelection, appendHighlightSpans, clearSelectionUi])

  const handleCopyExcerpt = async () => {
    const ok = await copyTextToClipboard(excerpt, { container: copyHostRef.current })
    if (ok) message.success('已复制摘录')
    else message.error('复制失败，请手动选择复制')
  }

  const collapseItems = useMemo(
    () =>
      groups.map((group) => {
        const fieldCount = group.items.filter((item) => item.kind === 'field' || item.text?.trim()).length
        const hits = hitCountById[group.id] || 0
        return {
          key: group.id,
          forceRender: true,
          label: (
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{group.label}</span>
              <Typography.Text type="secondary" className="text-xs font-normal">
                {fieldCount} 段
              </Typography.Text>
              {hits > 0 ? (
                <Typography.Text type="warning" className="text-xs font-normal">
                  {hits} 处命中
                </Typography.Text>
              ) : null}
            </span>
          ),
          children: (
            <div className="space-y-3 scroll-mt-2" data-handling-phase-id={group.id}>
              {group.items.length ? (
                group.items.map((item, index) => (
                  <HandlingOriginalSegmentBlock
                    key={`${group.id}-${index}`}
                    item={item}
                    keyword={locateKeyword}
                    index={index}
                    groupId={group.id}
                    manualRanges={rangesByItemKey[`${group.id}:${index}`] || []}
                  />
                ))
              ) : (
                <Typography.Text type="secondary">（无正文）</Typography.Text>
              )}
            </div>
          ) }
      }),
    [groups, hitCountById, locateKeyword, rangesByItemKey],
  )

  const toolbar = (
    <div className="mb-3 space-y-2 border-b border-ink-100 pb-3">
      {structured && groups.length ? (
        <div className="flex flex-wrap gap-1.5">
          {groups.map((group) => {
            const hits = hitCountById[group.id] || 0
            return (
              <Button
                key={group.id}
                size="small"
                type={expandedIds.includes(group.id) ? 'primary' : 'default'}
                ghost={expandedIds.includes(group.id)}
                onClick={() => jumpToPhase(group.id)}
              >
                {group.label}
                {hits > 0 ? ` · ${hits}` : ''}
              </Button>
            )
          })}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {structured && groups.length ? (
          <>
            <Input
              allowClear
              size="small"
              className="max-w-xs"
              placeholder="定位关键字"
              value={locateKeyword}
              onChange={(event) => {
                setLocateKeyword(event.target.value)
                setLocateHint(null)
              }}
              onPressEnter={applyLocate}
            />
            <Button size="small" onClick={applyLocate}>
              定位
            </Button>
            {locateHint ? (
              <Typography.Text type="secondary" className="text-xs">
                {locateHint}
              </Typography.Text>
            ) : null}
          </>
        ) : null}
        {highlights.length ? (
          <Button size="small" type="link" className="!px-0" onClick={() => setHighlights([])}>
            清除全部高亮
          </Button>
        ) : null}
      </div>
      <Typography.Text type="secondary" className="block text-xs">
        选中左侧原文后，可在选区旁点「高亮 / 加入摘录 / 高亮并加入摘录」；关闭弹窗后清空，不会保存。
      </Typography.Text>
    </div>
  )

  const leftContent =
    structured && groups.length ? (
      <Collapse
        activeKey={expandedIds}
        onChange={(keys) => {
          setExpandedIds(Array.isArray(keys) ? keys.map(String) : [String(keys)])
        }}
        items={collapseItems}
      />
    ) : (
      <Typography.Paragraph
        className="!mb-0 whitespace-pre-wrap"
        data-handling-group-id={HANDLING_PLAIN_GROUP_ID}
        data-handling-item-index="0"
      >
        {renderHandlingTextWithHighlights(
          text,
          locateKeyword,
          rangesByItemKey[`${HANDLING_PLAIN_GROUP_ID}:0`] || [],
        )}
      </Typography.Paragraph>
    )

  const selectionBubbleNode =
    selectionBubble && canAddExcerpt ? (
      <div
        className="fixed z-[1200] flex gap-1 rounded-md border border-ink-200 bg-white p-1 shadow-lg"
        style={{ top: selectionBubble.top, left: selectionBubble.left }}
        onMouseDown={(event) => event.preventDefault()}
      >
        <Button size="small" type="primary" disabled={!canHighlight} onClick={handleAddHighlight}>
          高亮
        </Button>
        <Button size="small" onClick={handleAddExcerpt}>
          加入摘录
        </Button>
        <Button size="small" type="primary" ghost disabled={!canAddExcerpt} onClick={handleHighlightAndExcerpt}>
          高亮并加入摘录
        </Button>
      </div>
    ) : null

  return (
    <Modal
      title={`处理意见（工单原文）${ticketId ? ` · ${ticketId}` : ''}`}
      open={open}
      onCancel={onClose}
      centered
      width={`min(96vw, ${HANDLING_ORIGINAL_TEXT_MODAL_MAX_WIDTH}px)`}
      zIndex={HANDLING_ORIGINAL_TEXT_MODAL_Z_INDEX}
      destroyOnClose
      footer={[
        <Button key="copy" onClick={handleCopy}>
          复制全文
        </Button>,
        <Button key="close" type="primary" onClick={onClose}>
          关闭
        </Button>,
      ]}
      styles={{
        body: {
          maxHeight: HANDLING_ORIGINAL_TEXT_MODAL_BODY_MAX_HEIGHT,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          paddingTop: 12 } }}
    >
      {toolbar}
      <div ref={copyHostRef} className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <div
          ref={leftPaneRef}
          className="flex min-h-0 min-w-0 flex-[2] flex-col"
          onMouseUp={captureSelection}
        >
          <div ref={bodyScrollRef} className="min-h-0 flex-1 overflow-y-auto pr-1">
            {leftContent}
          </div>
        </div>
        <div className="flex min-h-[180px] min-w-0 flex-1 flex-col border-t border-ink-100 pt-3 lg:border-l lg:border-t-0 lg:pl-3 lg:pt-0">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <Typography.Text strong className="text-sm">
              摘录
            </Typography.Text>
            <div className="flex flex-wrap gap-1">
              <Button size="small" disabled={!excerpt.trim()} onClick={handleCopyExcerpt}>
                复制摘录
              </Button>
              <Button size="small" disabled={!excerpt} onClick={() => setExcerpt('')}>
                清空
              </Button>
            </div>
          </div>
          <Input.TextArea
            className="min-h-0 flex-1"
            style={{ height: '100%', resize: 'none' }}
            placeholder="选中左侧后点「加入摘录」，或在此直接粘贴编辑"
            value={excerpt}
            onChange={(event) => setExcerpt(event.target.value)}
          />
        </div>
      </div>
      {selectionBubbleNode
        ? createPortal(selectionBubbleNode, document.body)
        : null}
    </Modal>
  )
}

/** @param {{ metaLine: string; ticketId?: string; postUse?: boolean }} props */
function TicketDetailDrawerTitle({ metaLine, ticketId, postUse = false }) {
  const showMetaTooltip = Boolean(metaLine?.trim() && metaLine !== '—')

  // 拆分工单号与剩余部分，在工单号后插入复制 icon
  let ticketSegment = ''
  let restSegment = ''
  if (ticketId?.trim() && metaLine?.startsWith(ticketId)) {
    ticketSegment = ticketId
    restSegment = metaLine.slice(ticketId.length)
  } else {
    restSegment = metaLine || ''
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-1">
      <div className="relative min-h-[1.25rem] w-full">
        <span className="relative z-[1] shrink-0 text-base font-semibold leading-none">
          {postUse ? '评价详情' : '工单详情'}
        </span>
        <div className="pointer-events-none absolute inset-y-0 left-20 right-0 flex items-center justify-center">
          <div className="pointer-events-auto">
            <TicketDetailSectionNav postUse={postUse} />
          </div>
        </div>
      </div>
      <Tooltip
        title={showMetaTooltip ? metaLine : undefined}
        getPopupContainer={() => document.body}
      >
        <Typography.Text
          type="secondary"
          className="block min-w-0 text-sm leading-snug"
          ellipsis={{ tooltip: false }}
        >
          {ticketSegment ? (
            <span className="inline-flex items-center gap-1">
              <span>{ticketSegment}</span>
              <ActionCopyIcon value={ticketSegment} />
              {restSegment ? <span>{restSegment}</span> : null}
            </span>
          ) : (
            restSegment
          )}
        </Typography.Text>
      </Tooltip>
    </div>
  )
}

/**
 * @param {{
 *   feedback: import('../lib/types.js').FeedbackRecord | null
 *   onClose: () => void
 *   onSavedClose?: () => void
 *   onDirtyChange?: (dirty: boolean) => void
 *   customerVisitById?: Map<string, import('../lib/postUseRating/visitRecords.js').PostUseVisitRecord>
 * }} props
 */
export default function FeedbackDrawer({ feedback: selected, onClose, onSavedClose, onDirtyChange, customerVisitById }) {
  const {
    feedbacks,
    adapter,
    updateFeedback,
    removeFeedback,
    reprocessOne,
    retagSession,
    importSession,
    sharedBackgroundTasks,
    settings,
    startPostUseJourneyEnrichment,
    productCatalogMeta,
    reprocessing } = useFeedbacks()
  const { can, user } = useAuth()
  const {
    enabled: reviewEnabled,
    isReviewDone,
    markReviewDone,
    clearReview } = useUserTicketReviews()
  const { detailSaveBlocked, detailSaveBlockedTip, postUseJourneyBlocked, postUseJourneyBlockedTip } =
    useSharedBackgroundTaskBlock()
  const canEdit = can('editRecord')
  const canRetag = can('retag')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const cachedFeedback = selected
    ? feedbacks.find((f) => f.id === selected.id) ?? selected
    : null
  // list 投影裁剪了大文本字段；抽屉需要全量，缺 rawText 键时按需拉单条
  const needsHydration = cachedFeedback != null && !('rawText' in cachedFeedback)
  const [fullFeedback, setFullFeedback] = useState(
    /** @type {import('../lib/types.js').FeedbackRecord | null} */ (null),
  )
  useEffect(() => {
    if (!selected?.id || !needsHydration) {
      setFullFeedback(null)
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const full = await adapter.getRecord(selected.id)
        if (!cancelled && full) setFullFeedback(full)
      } catch (err) {
        if (!cancelled) console.warn('[drawer] 拉取全量记录失败', err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selected?.id, needsHydration, adapter])
  // 重新打标后 context 里的记录可能比抽屉首次拉到的全量快照新；
  // 若仍优先 fullFeedback，根因（自动）会继续显示打标前的「待分析」。
  const feedback = useMemo(() => {
    if (!cachedFeedback) return fullFeedback
    if (!fullFeedback) return cachedFeedback
    if (getRecordRevision(cachedFeedback) > getRecordRevision(fullFeedback)) {
      return { ...fullFeedback, ...cachedFeedback }
    }
    return fullFeedback
  }, [cachedFeedback, fullFeedback])
  // 2026-12-18 设计 D22：按明细的 customerVisitId 取省代表回访记录；无 id 的存量明细回退读旧 customerVisit 快照
  const customerVisit = useMemo(
    () => resolveCustomerVisit(feedback, customerVisitById),
    [feedback, customerVisitById],
  )
  const isPostUseLibrary = isPostUseRatingLibraryRecord(feedback)
  const canEnrichPostUseJourney = useMemo(() => {
    if (!isPostUseRatingLibraryRecord(feedback)) return false
    return Boolean(resolvePostUseRatingProduct(feedback, getCatalogProducts()))
  }, [feedback, productCatalogMeta?.loadedAt])
  const canDeleteTicket = can('deleteData') && !isPostUseLibrary
  const [journeyEnriching, setJourneyEnriching] = useState(false)
  const [note, setNote] = useState(feedback?.note || '')
  const [listeningReviewed, setListeningReviewed] = useState(Boolean(feedback?.listeningReviewed))
  // 讨论状态三态单向：''未标记 / 'pending'待讨论 / 'done'已讨论；本地态仅允许「推进」
  const [discussionStatus, setDiscussionStatus] = useState(() =>
    normalizeDiscussionStatus(feedback?.discussionStatus))
  // 已保存态（形态骨架唯一判据，2026-11-26 修正）：Tag 只渲染已落库状态，
  // 本地勾选视觉仅体现在 Checkbox 的勾上——「页面上看到的」与「实际生效的」严格一致
  const savedDiscussionStatus = normalizeDiscussionStatus(feedback?.discussionStatus)
  const [sentiment, setSentiment] = useState(
    () => normalizeSentiment(feedback?.sentiment),
  )
  const [urgencyLevel, setUrgencyLevel] = useState(
    () => normalizeUrgencyLevel(feedback?.urgencyLevel, feedback?.sentiment),
  )
  const [requestScene, setRequestScene] = useState(feedback?.requestScene || '')
  const [problemType, setProblemType] = useState(feedback?.problemType || '')
  const [customProblemCategory, setCustomProblemCategory] = useState(
    () => normalizeCustomProblemCategory(feedback?.customProblemCategory),
  )
  const [journeyL1, setJourneyL1] = useState(feedback?.journeyL1 || '')
  const [journeyL2, setJourneyL2] = useState(feedback?.journeyL2 || '')
  const [establishedAction, setEstablishedAction] = useState('')
  const [establishedActionDetail, setEstablishedActionDetail] = useState('')
  const [actionId, setActionId] = useState('')
  const [linkedFromLibrary, setLinkedFromLibrary] = useState(false)
  // V3（12-14 C2）：显式确立模式（风险面①——linkedFromLibrary 只看 actionId 无法区分
  // 库选/手建）。null = 存量无标注，组件按 actionId/内容兜底判定（宁默认手建态）。
  const [establishedMode, setEstablishedMode] = useState(
    /** @type {'library' | 'manual' | null} */ (null),
  )
  // V3「新增」面板归属产品（null = 未改选，保存时不带 productOverride，落宿主产品）。
  const [newActionProductKey, setNewActionProductKey] = useState(null)
  const [customerRequest, setCustomerRequest] = useState('')
  const [painPoint, setPainPoint] = useState('')
  const [actionSchedule, setActionSchedule] = useState('')
  const [productGroupOptimization, setProductGroupOptimization] = useState('')
  const [designerOptimization, setDesignerOptimization] = useState('')
  const [rootCauseReview, setRootCauseReview] = useState('')
  const [rootCauseReviewTouched, setRootCauseReviewTouched] = useState(false)
  const [complaintCauseL1Review, setComplaintCauseL1Review] = useState('')
  const [complaintCauseL2Review, setComplaintCauseL2Review] = useState('')
  const [complaintCauseL3Review, setComplaintCauseL3Review] = useState('')
  const [complaintCauseReviewReason, setComplaintCauseReviewReason] = useState('')
  const [complaintCauseReviewTouched, setComplaintCauseReviewTouched] = useState(false)
  const [complaintCauseReviewEnabled, setComplaintCauseReviewEnabled] = useState(false)
  const [ticketTodoItems, setTicketTodoItems] = useState(/** @type {import('../domain/ticketTodo.js').TicketTodoItem[]} */ ([]))
  const [ticketTodoIncoming, setTicketTodoIncoming] = useState(
    /** @type {import('../domain/ticketTodo.js').TicketTodoIncomingRef[]} */ ([]),
  )
  const [todoAssigneeOptions, setTodoAssigneeOptions] = useState(
    /** @type {{ value: string; label: string; username: string; displayName: string; team?: string }[]} */ ([]),
  )
  const [retagging, setRetagging] = useState(false)
  const [saving, setSaving] = useState(false)
  const [reviewToggling, setReviewToggling] = useState(false)
  /** false | 'own_task' | 'other'（分级提示，见 recordRemoteStale.js） */
  const [remoteStale, setRemoteStale] = useState(false)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [conflictServerRecord, setConflictServerRecord] = useState(
    /** @type {import('../lib/types.js').FeedbackRecord | null} */ (null),
  )
  const [conflictRevision, setConflictRevision] = useState(0)
  const [forceSaving, setForceSaving] = useState(false)
  const baseRevisionRef = useRef(0)
  const baselineFormRef = useRef(/** @type {import('../domain/feedbackDrawerDirty.js').FeedbackDrawerFormSnapshot | null} */ (null))
  const pendingBaselineCaptureRef = useRef(false)
  const saveInFlightRef = useRef(false)
  const [drawerFormReady, setDrawerFormReady] = useState(false)
  const [handlingExpandOpen, setHandlingExpandOpen] = useState(false)

  const taxonomy = useMemo(
    () => (feedback ? getTaxonomyForRecord(feedback) : null),
    [feedback],
  )

  const handlingOriginalText = useMemo(() => {
    if (!feedback) return ''
    return extractHandlingOriginalTextForRecord(feedback)
  }, [feedback])

  /** 原文是否超过预览行数（按硬换行分段 + 行宽约 52 字/行估算，超过 5 行即截断并显示提示） */
  const isHandlingOriginalTextTruncated = useMemo(() => {
    const text = handlingOriginalText || ''
    if (!text) return false
    return estimateHandlingPreviewLineCount(text, HANDLING_PREVIEW_CHARS_PER_LINE) > HANDLING_PREVIEW_MAX_LINES
  }, [handlingOriginalText])

  /** 评价态原文（评价详情通栏正文卡，放大弹窗同源） */
  const ratingOriginalText = useMemo(() => {
    if (!feedback) return ''
    return feedback.rawText || feedback.commentText || feedback.lowScoreReason || ''
  }, [feedback])

  const isRatingOriginalTextTruncated = useMemo(() => {
    if (!ratingOriginalText) return false
    return estimateHandlingPreviewLineCount(ratingOriginalText, HANDLING_PREVIEW_CHARS_PER_LINE) > RATING_PREVIEW_MAX_LINES
  }, [ratingOriginalText])

  /** own_task 分级提示附带的任务进度行（自己持有的共享任务 / 本机会话兜底） */
  const remoteStaleTaskLine = useMemo(() => {
    if (remoteStale !== 'own_task') return ''
    const owned = (sharedBackgroundTasks || []).filter((task) => task.userId === user?.id)
    if (owned.length) {
      return owned.map((task) => formatBackgroundTaskProgressLine(task)).join('；')
    }
    if (importSession.active) return '数据导入进行中'
    if (retagSession.active) return '批量重新打标进行中'
    if (reprocessing) return '单条重新处理进行中'
    return ''
  }, [remoteStale, sharedBackgroundTasks, user?.id, importSession.active, retagSession.active, reprocessing])

  useEffect(() => {
    setHandlingExpandOpen(false)
  }, [feedback?.id])

  useEffect(() => {
    if (!canEdit) {
      setTodoAssigneeOptions([])
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const data = await apiFetch('/api/users/assignees')
        if (cancelled) return
        const options = (data.users || []).map(
          (u) => ({
            ...buildUserOption(u, data.users || []),
            team: u.team }),
        )
        setTodoAssigneeOptions(options)
      } catch {
        if (!cancelled && user?.id) {
          setTodoAssigneeOptions([{ ...buildUserOption(user, [user]), team: user.team }])
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [canEdit, user?.id, user?.username, user?.team])

  const l2Options = useMemo(() => {
    if (!taxonomy) return []
    const l1 = taxonomy.journeys.find((j) => j.label === journeyL1)
    return l1?.children || []
  }, [taxonomy, journeyL1])

  const sentimentSelectOptions = useMemo(
    () =>
      Object.entries(SENTIMENT_LABELS).map(([value, label]) => {
        const def = resolveTagDefinition({ dimension: 'sentiment', sentimentKey: value })
        return { value, label, title: def.body }
      }),
    [],
  )

  // V3「新增」面板归属产品目录名（C2）：改选 key → 目录标准名（保存时实时解析，避免双 state 漂移）。
  const newActionProductName = useMemo(() => {
    if (!newActionProductKey?.trim()) return ''
    return (
      getCatalogProducts().find((p) => p.key === newActionProductKey.trim())?.name ||
      newActionProductKey.trim()
    )
  }, [newActionProductKey])

  const applyFeedbackToForm = useCallback((record) => {
    if (!record) return
    setNote(record.note || '')
    setListeningReviewed(Boolean(record.listeningReviewed))
    setDiscussionStatus(normalizeDiscussionStatus(record.discussionStatus))
    setSentiment(normalizeSentiment(record.sentiment))
    setUrgencyLevel(normalizeUrgencyLevel(record.urgencyLevel, record.sentiment))
    setRequestScene(record.requestScene || '')
    setProblemType(record.problemType || '')
    setCustomProblemCategory(normalizeCustomProblemCategory(record.customProblemCategory))
    setJourneyL1(record.journeyL1 || '')
    setJourneyL2(record.journeyL2 || '')
    setEstablishedAction(getEstablishedActionDisplay(record))
    setEstablishedActionDetail(getEstablishedActionDetailDisplay(record))
    setActionId(record.actionId?.trim() || '')
    setLinkedFromLibrary(Boolean(record.actionId?.trim()))
    // V3：优先 record 落库标注（12-15 验收反馈 1b——保存「选择已有」重开须回显 library 态，
    // 不再兜底误落手建）；存量记录无标注 → null（组件按 actionId/内容兜底判定，宁默认手建态）。
    const savedMode = record.establishedActionMode
    setEstablishedMode(savedMode === 'library' || savedMode === 'manual' ? savedMode : null)
    setNewActionProductKey(null)
    setCustomerRequest(getCustomerRequestDraftDisplay(record))
    setPainPoint(getPainPointDraftDisplay(record))
    setActionSchedule(record.actionSchedule || '')
    setProductGroupOptimization(record.productGroupOptimization || '')
    setDesignerOptimization(record.designerOptimization || '')
    setRootCauseReview(getRootCauseReviewDraftDisplay(record))
    setRootCauseReviewTouched(false)
    const causeReview = getComplaintCauseReviewDraftDisplay(record)
    setComplaintCauseL1Review(causeReview.l1)
    setComplaintCauseL2Review(causeReview.l2)
    setComplaintCauseL3Review(causeReview.l3)
    setComplaintCauseReviewReason(causeReview.reason)
    setComplaintCauseReviewTouched(false)
    setComplaintCauseReviewEnabled(isCompleteComplaintCauseReview(record))
    setTicketTodoItems(getTicketTodoDraftItems(record))
    setTicketTodoIncoming(normalizeTicketTodoIncoming(record.ticketTodoIncoming))
  }, [])

  useEffect(() => {
    if (!feedback?.id) {
      setDrawerFormReady(false)
      baselineFormRef.current = null
      pendingBaselineCaptureRef.current = false
      return
    }

    let cancelled = false
    setDrawerFormReady(false)
    baselineFormRef.current = null
    pendingBaselineCaptureRef.current = false
    baseRevisionRef.current = getRecordRevision(feedback)
    setRemoteStale(false)
    applyFeedbackToForm(feedback)

    ;(async () => {
      const actionId = feedback.actionId?.trim()
      if (actionId) {
        try {
          const item = await getActionItem(actionId)
          if (!cancelled && item) {
            setEstablishedAction(item.content)
            setEstablishedActionDetail(item.detail || '')
            setActionSchedule(getActionItemDisplayScheduleAt(item))
          }
        } catch {
          /* 保留工单副本 */
        }
      }
      if (!cancelled) {
        pendingBaselineCaptureRef.current = true
        setDrawerFormReady(true)
      }
    })()

    return () => {
      cancelled = true
    }
    // 仅在切换工单时重置表单，避免轮询同步覆盖编辑中内容
    // eslint-disable-next-line react-hooks/exhaustive-deps -- feedback fields intentionally omitted
  }, [feedback?.id, applyFeedbackToForm])

  useEffect(() => {
    if (!feedback?.id) return
    const latestRevision = getRecordRevision(feedback)
    const staleLevel = shouldShowRemoteRecordStale(feedback, baseRevisionRef.current, {
      userId: user?.id,
      retagActive: retagSession.active,
      importActive: importSession.active,
      reprocessingActive: reprocessing,
      sharedBackgroundTasks })
    if (!staleLevel) {
      baseRevisionRef.current = latestRevision
      setRemoteStale(false)
      return
    }
    // own_task / other 都显示提示；基准版本不推进，由用户点「加载最新」或保存校验兜底
    setRemoteStale(staleLevel)
  }, [
    feedback?.id,
    feedback?.recordRevision,
    feedback?.updatedBy?.userId,
    importSession.active,
    retagSession.active,
    reprocessing,
    sharedBackgroundTasks,
    user?.id,
  ])

  const optimizationServiceText = feedback?.optimizationService?.trim() || ''

  const journeyDisplay = useMemo(() => {
    const l1 = journeyL1?.trim() || TAG_UNRECOGNIZED
    const l2 = journeyL2?.trim()
    return l2 ? `${l1}、${l2}` : l1
  }, [journeyL1, journeyL2])

  const ticketMetaLine = useMemo(() => {
    if (!feedback) return '—'
    if (isPostUseRatingLibraryRecord(feedback)) {
      const product = feedback.productName || feedback.product || ''
      const channel =
        feedback.channel === 'sms'
          ? '短信'
          : feedback.channel === 'console'
            ? '控制台'
            : feedback.channel || ''
      const score =
        feedback.ratingScore != null && Number.isFinite(Number(feedback.ratingScore))
          ? `${Number(feedback.ratingScore)} 分`
          : ''
      return [channel, score, product, DATA_SOURCE_LABELS.post_use_rating || '用后即评']
        .filter(Boolean)
        .join(' · ') || '—'
    }
    const product = feedback.product?.trim()
    const spec = feedback.productSpec?.trim()
    let productText = product || spec || ''
    if (product && spec && spec !== product) {
      productText = `${product}（${spec}）`
    }
    const source =
      DATA_SOURCE_LABELS[feedback.dataSourceType] || feedback.dataSourceType || ''
    return [feedback.ticketId?.trim(), productText, source].filter(Boolean).join(' · ') || '—'
  }, [feedback])

  const enrichPostUseJourney = async (includeLegacyKeywordJourneys = false) => {
    if (!feedback?.id) return
    setJourneyEnriching(true)
    try {
      await startPostUseJourneyEnrichment([feedback.id], { includeLegacyKeywordJourneys })
      const saved = await adapter.getRecord(feedback.id)
      if (saved) {
        setJourneyL1(saved.journeyL1 || '')
        setJourneyL2(saved.journeyL2 || '')
        baseRevisionRef.current = getRecordRevision(saved)
        setFullFeedback(saved)
      }
    } catch (err) {
      if (err?.code === 'RETAG_CANCELLED') message.info('任务已取消')
      else message.error(err instanceof Error ? err.message : '旅程补全失败')
    } finally {
      setJourneyEnriching(false)
    }
  }

  const handleEnrichPostUseJourney = () => {
    if (!feedback?.id || !canEnrichPostUseJourney || postUseJourneyBlocked) return
    if (isLegacyPostUseKeywordJourney(feedback)) {
      Modal.confirm({
        title: '按产品模板重打这条旅程',
        content: `当前是关键词结果「${feedback.journeyL1 || '—'}」。确认后会按产品模板覆盖。`,
        okText: '重打',
        cancelText: '取消',
        onOk: () => {
          void enrichPostUseJourney(true)
        },
      })
      return
    }
    if (!needsPostUseJourney(feedback, settings)) {
      if (classifyPostUseJourney(feedback, settings) === 'llm_unknown') {
        message.info('模型已判这条评价无法识别用户旅程；如需重试，请在批量补全弹窗勾选「重试模型已判未识别」')
        return
      }
      message.info('这条评价的用户旅程已补全')
      return
    }
    void enrichPostUseJourney(false)
  }

  const drawerFormSnapshot = useMemo(
    () => ({
      note,
      listeningReviewed,
      discussionStatus,
      sentiment,
      urgencyLevel,
      requestScene,
      problemType,
      customProblemCategory,
      journeyL1,
      journeyL2,
      customerRequest,
      painPoint,
      productGroupOptimization,
      designerOptimization,
      establishedAction,
      establishedActionDetail,
      actionSchedule,
      actionId,
      rootCauseReview,
      complaintCauseL1Review,
      complaintCauseL2Review,
      complaintCauseL3Review,
      complaintCauseReviewReason,
      ticketTodoItems,
      ticketTodoIncoming }),
    [
      note,
      listeningReviewed,
      discussionStatus,
      sentiment,
      urgencyLevel,
      requestScene,
      problemType,
      customProblemCategory,
      journeyL1,
      journeyL2,
      customerRequest,
      painPoint,
      productGroupOptimization,
      designerOptimization,
      establishedAction,
      establishedActionDetail,
      actionSchedule,
      actionId,
      rootCauseReview,
      complaintCauseL1Review,
      complaintCauseL2Review,
      complaintCauseL3Review,
      complaintCauseReviewReason,
      ticketTodoItems,
      ticketTodoIncoming,
    ],
  )

  useEffect(() => {
    if (!pendingBaselineCaptureRef.current) return
    baselineFormRef.current = drawerFormSnapshot
    pendingBaselineCaptureRef.current = false
  }, [drawerFormSnapshot])

  const isDrawerDirty = useMemo(() => {
    if (!canEdit || !feedback || !drawerFormReady) return false
    const baseline = baselineFormRef.current
    if (!baseline) return false
    return !areFeedbackDrawerFormSnapshotsEqual(baseline, drawerFormSnapshot)
  }, [canEdit, feedback, drawerFormReady, drawerFormSnapshot])

  const handleRequestClose = useCallback(() => {
    onClose()
  }, [onClose])

  const handleDeleteTicket = async () => {
    if (!can('deleteData') || !feedback?.id || deleting) return
    setDeleting(true)
    try {
      await removeFeedback(feedback.id)
      const label = feedback.ticketId ? `工单 ${feedback.ticketId}` : '工单'
      message.success(`${label} 已删除`)
      setDeleteOpen(false)
      onDirtyChange?.(false)
      ;(onSavedClose ?? onClose)()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '删除失败，请重试')
    } finally {
      setDeleting(false)
    }
  }

  useEffect(() => {
    if (!feedback) {
      onDirtyChange?.(false)
      return
    }
    onDirtyChange?.(Boolean(isDrawerDirty))
    return () => onDirtyChange?.(false)
  }, [feedback, isDrawerDirty, onDirtyChange])

  if (!feedback) return null

  const buildSavePatch = () => {
    const journey = { journeyL1, journeyL2 }
    return {
      note,
      // 一旦保存为已听音，不可再取消
      listeningReviewed: Boolean(feedback.listeningReviewed) || Boolean(listeningReviewed),
      // 讨论状态三态单向：本地只允许推进，服务写链再 max 闩锁兜底（跨用户不可回退）
      discussionStatus:
        discussionStatus === 'done'
          ? 'done'
          : discussionStatus === 'pending'
            ? (feedback.discussionStatus === 'done' ? 'done' : 'pending')
            : normalizeDiscussionStatus(feedback.discussionStatus),
      themes: themesFromJourney(journey),
      sentiment,
      urgencyLevel,
      requestScene,
      problemType,
      ...(isComplaintTicket(feedback)
        ? { customProblemCategory: normalizeCustomProblemCategory(customProblemCategory) }
        : {}),
      ...buildCustomerRequestSavePatch(feedback, customerRequest),
      ...buildPainPointSavePatch(feedback, painPoint),
      ...buildDetailOptimizationSavePatch({
        productGroupOptimization,
        designerOptimization }),
      ...journey }
  }

  const buildDraftRecord = () => {
    const patch = buildSavePatch()
    let draft = { ...feedback, ...patch }
    if (shouldIncludeRootCauseReviewInSave(feedback, rootCauseReviewTouched)) {
      draft = {
        ...draft,
        rootCauseReview: normalizeRootCauseReviewInput(rootCauseReview) }
    }
    if (shouldIncludeComplaintCauseReviewInSave(feedback, complaintCauseReviewTouched)) {
      if (complaintCauseReviewEnabled) {
        draft = {
          ...draft,
          ...normalizeComplaintCauseReviewInput({
            l1: complaintCauseL1Review,
            l2: complaintCauseL2Review,
            l3: complaintCauseL3Review,
            reason: complaintCauseReviewReason }) }
      } else {
        draft = { ...draft, ...clearComplaintCauseReviewFields() }
      }
    }
    return draft
  }

  const handleReviewToggle = async (event) => {
    const checked = event.target.checked
    if (!feedback?.id || reviewToggling) return
    setReviewToggling(true)
    try {
      if (checked) {
        await markReviewDone(feedback.id, 'manual')
      } else {
        await clearReview(feedback.id)
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '更新处理状态失败')
    } finally {
      setReviewToggling(false)
    }
  }

  const finalizeSave = async (patch, saveOptions = {}) => {
    // Validate local patches before creating/updating library items, so a later
    // failure cannot leave orphan action items after the user retries save.
    if (shouldIncludeRootCauseReviewInSave(feedback, rootCauseReviewTouched)) {
      patch.rootCauseReview = normalizeRootCauseReviewInput(rootCauseReview)
    }
    if (shouldIncludeComplaintCauseReviewInSave(feedback, complaintCauseReviewTouched)) {
      if (complaintCauseReviewEnabled) {
        const causePatch = normalizeComplaintCauseReviewInput({
          l1: complaintCauseL1Review,
          l2: complaintCauseL2Review,
          l3: complaintCauseL3Review,
          reason: complaintCauseReviewReason })
        if (!isCompleteComplaintCauseReview(causePatch)) {
          throw new Error('发起复核需选择完整的一/二/三级投诉原因并填写申请原因')
        }
        Object.assign(patch, causePatch)
      } else {
        Object.assign(patch, clearComplaintCauseReviewFields())
      }
    }
    const hadAction = Boolean(
      getEstablishedActionDisplay(feedback) || String(feedback.actionId || '').trim(),
    )
    const actionPatch = await persistEstablishedActionForTicket(feedback, {
      content: establishedAction,
      detail: establishedActionDetail,
      scheduleAt: actionSchedule,
      actionId,
      linkedFromLibrary,
      // V3「新增」面板改选产品（C2）：归属 override——productKey=下拉值、productName=目录名。
      // 仅 manual 模式且改选过时生效；快照仍取宿主记录（问题证据不随归属变化）。
      ...(establishedMode === 'manual' && newActionProductKey?.trim()
        ? { productOverride: { productKey: newActionProductKey.trim(), productName: newActionProductName } }
        : null) })
    Object.assign(patch, actionPatch)
    const nextActionId = String(actionPatch.actionId ?? actionId ?? '').trim()
    if ('actionId' in actionPatch) {
      setActionId(nextActionId)
    }
    Object.assign(
      patch,
      buildTicketTodoSavePatch(
        feedback,
        markOpenTicketTodosConvertedWhenEstablishingAction(ticketTodoItems, {
          hadAction,
          nowHasAction: Boolean(String(establishedAction || '').trim() || nextActionId),
          linkedActionId: nextActionId }).map((item) => {
          if (getTicketTodoResolution(item) !== 'converted_to_action' || item.linkedActionId?.trim()) {
            return item
          }
          return nextActionId ? { ...item, linkedActionId: nextActionId } : item
        }),
        user?.id ? { userId: user.id, username: user.username || user.id } : null,
      ),
    )
    const actor = user?.id ? { userId: user.id, username: user.username || user.id } : null
    const previousIncoming = normalizeTicketTodoIncoming(feedback.ticketTodoIncoming)
    const nextIncoming = normalizeTicketTodoIncoming(ticketTodoIncoming)
    const previousIncomingKeys = new Set(previousIncoming.map((row) => `${row.hostRecordId}::${row.itemId}`))
    const nextIncomingKeys = new Set(nextIncoming.map((row) => `${row.hostRecordId}::${row.itemId}`))
    if (actor) {
      for (const row of nextIncoming) {
        if (previousIncomingKeys.has(`${row.hostRecordId}::${row.itemId}`)) continue
        const host =
          feedbacks.find((item) => item.id === row.hostRecordId) ||
          (await adapter.getRecord?.(row.hostRecordId))
        if (!host) throw new Error('未找到待办所在工单，无法关联')
        await persistTicketTodoLinkChange({
          hostRecord: host,
          itemId: row.itemId,
          ticketId: feedback.ticketId,
          mode: 'link',
          actor,
          feedbacks,
          adapter,
          updateFeedback })
      }
      for (const row of previousIncoming) {
        if (nextIncomingKeys.has(`${row.hostRecordId}::${row.itemId}`)) continue
        const host =
          feedbacks.find((item) => item.id === row.hostRecordId) ||
          (await adapter.getRecord?.(row.hostRecordId))
        if (!host) continue
        await persistTicketTodoLinkChange({
          hostRecord: host,
          itemId: row.itemId,
          ticketId: feedback.ticketId,
          mode: 'unlink',
          actor,
          feedbacks,
          adapter,
          updateFeedback })
      }
    }
    const previousHostItems = getTicketTodoDraftItems(feedback)
    const mergeBase = saveOptions.mergeBase || feedback
    const saved = await updateFeedback(feedback.id, patch, {
      expectedRevision: saveOptions.expectedRevision ?? baseRevisionRef.current,
      mergeBase,
      skipConflictCheck: saveOptions.skipConflictCheck,
      forceOverwrite: saveOptions.forceOverwrite })
    const merged = { ...feedback, ...saved }
    const nextHostItems = getTicketTodoDraftItems(merged)

    // 主 PATCH 已完成：更新 UI 状态、关闭抽屉，让用户立即得到反馈
    baseRevisionRef.current = getRecordRevision(saved)
    setRemoteStale(false)
    applyFeedbackToForm(merged)
    pendingBaselineCaptureRef.current = true
    onDirtyChange?.(false)
    if (reviewEnabled) {
      try {
        await markReviewDone(merged.id, 'save')
      } catch {
        message.warning('工单已保存，但「已处理」标记同步失败')
      }
    }
    const label = feedback.ticketId ? `工单 ${feedback.ticketId}` : '工单'
    message.success(`${label} 已保存`)
    ;(onSavedClose ?? onClose)()

    // 级联同步：后台异步执行，不阻塞 UI
    // syncTicketTodoIncoming / syncFirstTicketSnapshots / syncLinkedTickets / persistEstablishedAction
    void (async () => {
      try {
        await syncTicketTodoIncoming({
          hostRecord: merged,
          previousItems: previousHostItems,
          nextItems: nextHostItems,
          feedbacks,
          adapter,
          updateFeedback })
        if (merged.actionId?.trim()) {
          await syncFirstTicketSnapshotsForRecord(merged)
          if (!linkedFromLibrary) {
            await syncLinkedTicketsForActionIds([merged.actionId], feedbacks, updateFeedback)
          }
          for (const item of nextHostItems) {
            if (getTicketTodoResolution(item) !== 'converted_to_action') continue
            await persistEstablishedActionOnLinkedTickets({
              actionId: item.linkedActionId || merged.actionId,
              hostRecord: merged,
              linkedTicketIds: normalizeTicketTodoLinkedTicketIds(item, merged.ticketId),
              feedbacks,
              adapter,
              updateFeedback })
          }
        }
      } catch (err) {
        console.warn('[finalizeSave] 级联同步失败（主保存已完成）', err)
      }
    })()
  }

  const save = async (saveOptions = {}) => {
    if (saveInFlightRef.current || saving || forceSaving) return
    if (detailSaveBlocked) {
      message.warning(detailSaveBlockedTip || '当前无法保存工单')
      return
    }
    saveInFlightRef.current = true
    setSaving(true)
    try {
      const patch = buildSavePatch()
      await finalizeSave(patch, saveOptions)
    } catch (err) {
      const conflict = toRecordConflictError(err)
      if (conflict) {
        setConflictServerRecord(conflict.current)
        setConflictRevision(conflict.currentRevision)
        setConflictOpen(true)
        return
      }
      message.error(err instanceof Error ? err.message : '保存失败，请重试')
    } finally {
      saveInFlightRef.current = false
      setSaving(false)
    }
  }

  const handleReloadLatestAfterConflict = () => {
    if (!conflictServerRecord) {
      setConflictOpen(false)
      return
    }
    applyFeedbackToForm(conflictServerRecord)
    baseRevisionRef.current = getRecordRevision(conflictServerRecord)
    setRemoteStale(false)
    setConflictOpen(false)
    message.info('已加载服务器最新内容')
  }

  const handleForceSaveAfterConflict = async () => {
    if (!conflictServerRecord || !canEdit) return
    if (saveInFlightRef.current || forceSaving) return
    saveInFlightRef.current = true
    setForceSaving(true)
    try {
      const patch = buildSavePatch()
      await finalizeSave(patch, {
        expectedRevision: conflictRevision,
        mergeBase: conflictServerRecord,
        forceOverwrite: true })
      setConflictOpen(false)
    } catch (err) {
      const again = toRecordConflictError(err)
      if (again) {
        setConflictServerRecord(again.current)
        setConflictRevision(again.currentRevision)
        message.warning('服务器版本再次变化，请重新加载后再试')
        return
      }
      message.error(err instanceof Error ? err.message : '覆盖保存失败')
    } finally {
      saveInFlightRef.current = false
      setForceSaving(false)
    }
  }

  const handleReloadStaleRemote = () => {
    if (!feedback) return
    applyFeedbackToForm(feedback)
    baseRevisionRef.current = getRecordRevision(feedback)
    setRemoteStale(false)
    message.info('已同步列表中的最新内容')
  }

  const bulkRetagActive = retagSession.active
  const manualTagHint = formatManualTagFieldsHint(feedback)
  const retagTooltipTitle = bulkRetagActive
    ? RETAG_DETAIL_IN_PROGRESS_TIP
    : manualTagHint
      ? `${RETAG_DEFAULT_TIP}\n以下维度已人工保存，重新打标时将保留：${manualTagHint}。`
      : RETAG_DEFAULT_TIP

  const handleRetag = async () => {
    if (bulkRetagActive) return
    setRetagging(true)
    try {
      await reprocessOne(feedback.id)
      const label = feedback.ticketId ? `工单 ${feedback.ticketId}` : '工单'
      message.success(`${label} 已重新打标`)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '重新打标失败，请重试')
    } finally {
      setRetagging(false)
    }
  }

  return (
    <>
    <Drawer
      title={<TicketDetailDrawerTitle metaLine={ticketMetaLine} ticketId={feedback?.ticketId} postUse={isPostUseLibrary} />}
      size={TICKET_DETAIL_DRAWER_WIDTH}
      open={Boolean(feedback)}
      onClose={handleRequestClose}
      closable={{ placement: 'end' }}
      destroyOnClose
      zIndex={1010}
      styles={{
        section: { overflow: 'hidden' },
        body: { overflowX: 'hidden', overflowY: 'auto' } }}
      footer={
        reviewEnabled || canEdit || canDeleteTicket || (canRetag && !isPostUseLibrary) || (canRetag && canEnrichPostUseJourney) ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {reviewEnabled ? (
              <Checkbox
                checked={Boolean(feedback?.id && isReviewDone(feedback.id))}
                disabled={!feedback?.id || reviewToggling}
                onChange={(event) => void handleReviewToggle(event)}
              >
                已处理
              </Checkbox>
            ) : null}
            {/* 2026-11-25 拍板：听音 Checkbox 移入「优化建议→人工复核」标记行（与待讨论并排），footer 不再展示 */}
            {canDeleteTicket && (
              <Button
                type="text"
                danger
                disabled={!feedback?.id || deleting}
                onClick={() => setDeleteOpen(true)}
              >
                删除
              </Button>
            )}
            <div className="ml-auto flex shrink-0 gap-2">
              {canRetag && canEnrichPostUseJourney && (
                <Tooltip title={postUseJourneyBlocked ? postUseJourneyBlockedTip : undefined}>
                  <span className="inline-block">
                    <Button
                      className="min-w-[5.5rem]"
                      loading={journeyEnriching}
                      disabled={postUseJourneyBlocked}
                      onClick={() => void handleEnrichPostUseJourney()}
                    >
                      补全用户旅程
                    </Button>
                  </span>
                </Tooltip>
              )}
              {canRetag && !isPostUseLibrary && (
                <Tooltip title={retagTooltipTitle}>
                  <Button
                    className="min-w-[5.5rem]"
                    loading={retagging}
                    disabled={bulkRetagActive}
                    onClick={handleRetag}
                  >
                    重新打标
                  </Button>
                </Tooltip>
              )}
              {canEdit && (
                <Tooltip
                  title={
                    detailSaveBlocked
                      ? detailSaveBlockedTip
                      : SAVE_DETAIL_TIP
                  }
                >
                  <Button
                    type="primary"
                    className="min-w-[4.5rem]"
                    loading={saving}
                    disabled={detailSaveBlocked}
                    onClick={() => save()}
                  >
                    保存
                  </Button>
                </Tooltip>
              )}
            </div>
          </div>
        ) : null
      }
    >
      <div className="min-w-0 max-w-full drawer-space-y overflow-x-hidden">
        {remoteStale === 'other' ? (
          <Alert
            type="warning"
            showIcon
            message={`${isPostUseLibrary ? '此评价' : '此工单'}已被他人更新`}
            description={
              <>
                {formatRecordUpdatedByLine(feedback) || '列表数据已同步为较新版本。'}
                {' '}
                继续编辑可能覆盖他人修改；保存时将再次校验。
              </>
            }
            action={
              <Button size="small" onClick={handleReloadStaleRemote}>
                加载最新
              </Button>
            }
          />
        ) : null}
        {remoteStale === 'own_task' ? (
          <Alert
            type="info"
            showIcon
            message={`${isPostUseLibrary ? '此评价' : '此工单'}已被你发起的批量任务更新`}
            description={
              <>
                {remoteStaleTaskLine
                  ? `${remoteStaleTaskLine}。`
                  : null}{' '}
                列表数据已同步为较新版本，如需基于最新内容继续编辑请加载。
              </>
            }
            action={
              <Button size="small" onClick={handleReloadStaleRemote}>
                加载最新
              </Button>
            }
          />
        ) : null}

        {isPostUseLibrary ? (
          <div id="rating-detail-content" className="scroll-mt-2 drawer-section-gap">
            <div className="section-title">用后即评</div>
            {/* 评价原文（通栏正文卡；渠道/评分/产品已由抽屉标题区 meta 行承载） */}
            <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">评价原文</span><div>
                {ratingOriginalText ? (
                  <Button
                    type="link"
                    size="small"
                    className="!h-auto !px-0 !py-0 text-xs"
                    icon={<ExpandOutlined />}
                    onClick={() => setHandlingExpandOpen(true)}
                  >
                    放大查看
                  </Button>
                ) : null}
              </div></div>
              <div className="relative border-l-[3px] border-brand-500 pl-3">
                <div className="line-clamp-6 whitespace-pre-wrap text-[13px] leading-[1.7]">
                  {ratingOriginalText || '—'}
                </div>
                {isRatingOriginalTextTruncated ? (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end bg-gradient-to-t from-white to-transparent" />
                ) : null}
              </div>
              {isRatingOriginalTextTruncated ? (
                <Typography.Text type="secondary" className="mt-1 block text-xs">
                  已截断 · 全文 {ratingOriginalText.length} 字，完整内容请点「放大查看」
                </Typography.Text>
              ) : null}
            </div>
            {customerVisit ? (
              <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">省代表回访</span></div>
                <div className="space-y-3">
                  {/* ① 谁：短字段横排（ActionCopyIcon：value 为空自动不渲染，复制入参=展示值回退链） */}
                  <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
                    <span className="inline-flex items-center gap-1">
                      <Typography.Text type="secondary">客户名称：</Typography.Text>
                      <Typography.Text>{customerVisit.groupName || customerVisit.customerName || customerVisit.userInfoDetail || customerVisit.userInfo || '—'}</Typography.Text>
                      <ActionCopyIcon value={customerVisit.groupName || customerVisit.customerName || customerVisit.userInfoDetail || customerVisit.userInfo || ''} />
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Typography.Text type="secondary">客户编码：</Typography.Text>
                      <Typography.Text>{customerVisit.customerCode || '—'}</Typography.Text>
                      <ActionCopyIcon value={customerVisit.customerCode || ''} />
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Typography.Text type="secondary">登录账号名称：</Typography.Text>
                      <Typography.Text>{customerVisit.loginAccountName || '—'}</Typography.Text>
                      <ActionCopyIcon value={customerVisit.loginAccountName || ''} />
                    </span>
                  </div>
                  {/* ② 说了什么 */}
                  <div>
                    <Typography.Text type="secondary" className="mb-1 block text-xs">
                      回访反馈信息
                    </Typography.Text>
                    <Typography.Paragraph className="!mb-0 whitespace-pre-wrap text-[13px]">
                      {customerVisit.visitFeedbackDetail || customerVisit.visitResult || '—'}
                    </Typography.Paragraph>
                  </div>
                  {/* ③ 内部判断 */}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <Typography.Text type="secondary" className="mb-1 block text-xs">
                        回访反馈信息-内部评估
                      </Typography.Text>
                      <Typography.Paragraph className="!mb-0 whitespace-pre-wrap text-[13px]">
                        {customerVisit.internalEvaluationDetail || customerVisit.internalConclusion || '—'}
                      </Typography.Paragraph>
                    </div>
                    <div>
                      <Typography.Text type="secondary" className="mb-1 block text-xs">
                        内部结论
                      </Typography.Text>
                      <Typography.Paragraph className="!mb-0 whitespace-pre-wrap text-[13px]">
                        {customerVisit.internalConclusion || '—'}
                      </Typography.Paragraph>
                      {/* 12-19 设计 §3.1：相应投诉工单有值即显示，不再按 scoreSource 门控 */}
                      {customerVisit.originalTicketId ? (
                        <Typography.Text type="secondary" className="mt-1 block text-xs">
                          相应投诉工单：{customerVisit.originalTicketId}
                        </Typography.Text>
                      ) : null}
                    </div>
                  </div>
                  {/* ④ 摘要 */}
                  <div>
                    <Typography.Text type="secondary" className="mb-1 block text-xs">
                      反馈摘要
                    </Typography.Text>
                    <Typography.Paragraph className="!mb-0 whitespace-pre-wrap text-[13px]">
                      {customerVisit.feedbackSummary || '—'}
                    </Typography.Paragraph>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* 1 · 工单内容 */}
        {!isPostUseLibrary ? (
        <div id="ticket-detail-content" className="scroll-mt-2 drawer-section-gap">
          <div className="section-title">工单内容</div>

          <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">处理意见（工单原文）</span><div>
              {handlingOriginalText ? (
                <Button
                  type="link"
                  size="small"
                  className="!h-auto !px-0 !py-0 text-xs"
                  icon={<ExpandOutlined />}
                  onClick={() => setHandlingExpandOpen(true)}
                >
                  放大查看
                </Button>
              ) : null}
            </div></div>
            <div className="relative border-l-[3px] border-brand-500 pl-3 [&_.fi-rawtext]:leading-[1.7]">
              <div className="fi-rawtext line-clamp-5 whitespace-pre-wrap text-[13px]">
                {handlingOriginalText || '—'}
              </div>
              {isHandlingOriginalTextTruncated ? (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end bg-gradient-to-t from-white to-transparent" />
              ) : null}
            </div>
            {isHandlingOriginalTextTruncated ? (
              <Typography.Text type="secondary" className="mt-1 block text-xs">
                已截断 · 全文 {handlingOriginalText.length} 字，完整内容请点「放大查看」
              </Typography.Text>
            ) : null}
            <Typography.Text type="secondary" className="mt-1 block text-xs">
              ⌗ 优先展示「处理意见」列；若为「无/不涉及」等占位或无内容，则展示「受理内容」。
            </Typography.Text>
          </div>

          {/* 客户信息 + 回访满意度 + 不满意原因：合并紧凑条（元信息降权，浅灰底） */}
          {(() => {
            const groupName = getSourceColumnValue(feedback, '集团名称')
            const loginAccountName = getSourceColumnValue(feedback, '登录账号名称')
            const followUp = isFollowUpEnrichableRecord(feedback)
            const dissatisfiedReasons = followUp ? getFollowUpDissatisfiedReasonsDisplay(feedback) : ''
            if (!groupName && !loginAccountName && !followUp) return null
            return (
              <div className="rounded-lg bg-ink-50/60 p-3">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs">
                  {groupName ? (
                    <span className="inline-flex items-center gap-1">
                      <Typography.Text type="secondary">客户名称：</Typography.Text>
                      <Typography.Text>{groupName}</Typography.Text>
                      <ActionCopyIcon value={groupName} />
                    </span>
                  ) : null}
                  {loginAccountName ? (
                    <span className="inline-flex items-center gap-1">
                      <Typography.Text type="secondary">登录账号名称：</Typography.Text>
                      <Typography.Text>{loginAccountName}</Typography.Text>
                      <ActionCopyIcon value={loginAccountName} />
                    </span>
                  ) : null}
                  {followUp ? (
                    <span className="inline-flex items-center gap-1">
                      <Typography.Text type="secondary">回访满意度：</Typography.Text>
                      <Typography.Text>{getFollowUpSatisfactionDisplay(feedback)}</Typography.Text>
                      <Typography.Text type="secondary">（回访导入 · 只读）</Typography.Text>
                    </span>
                  ) : null}
                </div>
                {followUp && dissatisfiedReasons?.trim() ? (
                  <div className="mt-1 text-xs">
                    <Typography.Text type="secondary">不满意原因：</Typography.Text>
                    <Typography.Text className="whitespace-pre-wrap">{dissatisfiedReasons}</Typography.Text>
                  </div>
                ) : null}
              </div>
            )
          })()}
        </div>
        ) : null}

        {/* 2 · 工单分析 */}
        <div
          id={isPostUseLibrary ? 'rating-detail-analysis' : 'ticket-detail-analysis'}
          className="scroll-mt-2 drawer-section-gap"
        >
          <div className="section-title">
            {isPostUseLibrary ? '评价分析' : '工单分析'}
          </div>

          <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">
              <span className="inline-flex flex-wrap items-center gap-2">
                <span className="shrink-0">客户请求内容</span>
                <Tooltip title="工单全流程中客户核心诉求的精炼摘要（≤120 字，最长 200）。">
                  <Typography.Text type="secondary" className="cursor-help text-xs">
                    ⓘ
                  </Typography.Text>
                </Tooltip>
                <CustomerRequestSourceTag record={feedback} />
              </span>
            </span></div>
            {canEdit ? (
              <Input.TextArea
                rows={2}
                placeholder="默认为空"
                maxLength={CUSTOMER_REQUEST_MANUAL_MAX_LENGTH}
                showCount
                value={customerRequest}
                onChange={(e) => {
                  setCustomerRequest(
                    normalizeManualCustomerRequest(e.target.value),
                  )
                }}
              />
            ) : (
              <Typography.Paragraph className="!mb-0 whitespace-pre-wrap">
                {getDisplayCustomerRequest(feedback) || '—'}
              </Typography.Paragraph>
            )}
          </div>

          <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">
              <span className="inline-flex flex-wrap items-center gap-2">
                <span className="shrink-0">需求痛点挖掘</span>
                <Tooltip title="从客户表述中提炼最核心的未满足诉求或问题本质（≤120 字，最长 200）。">
                  <Typography.Text type="secondary" className="cursor-help text-xs">
                    ⓘ
                  </Typography.Text>
                </Tooltip>
                <PainPointSourceTag record={feedback} />
              </span>
            </span></div>
            {canEdit ? (
              <Input.TextArea
                rows={2}
                placeholder="默认为空"
                maxLength={PAIN_POINT_MANUAL_MAX_LENGTH}
                showCount
                value={painPoint}
                onChange={(e) => {
                  setPainPoint(normalizeManualPainPoint(e.target.value))
                }}
              />
            ) : (
              <Typography.Paragraph className="!mb-0 whitespace-pre-wrap">
                {getDisplayPainPoint(feedback) || '—'}
              </Typography.Paragraph>
            )}
          </div>

          <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">根因排查</span></div>
            <div className="sub-section-box">
              <div className="sub-section-label">
                <span>自动生成</span>
                <AutoRootCauseTag record={feedback} />
              </div>
              <Descriptions
                column={1}
                size="small"
                bordered
                items={[
                  {
                    key: 'auto',
                    label: '根因（自动）',
                    children: getAutoRootCauseDisplay(feedback) || '—' },
                ]}
              />

              <div className="mt-3">
                <div className="sub-section-label">人工复核</div>
                {canEdit ? (
                  <>
                    <Typography.Text type="secondary" className="block text-xs">
                      {getRootCauseReviewEditorHint(feedback)}
                    </Typography.Text>
                    {!isRootCauseReviewManuallyMaintained(feedback) &&
                    getRootCauseReviewImportSuggestion(feedback) ? (
                      <div className="flex items-center justify-between gap-2 rounded bg-ink-50 px-2 py-1 text-xs">
                        <Typography.Text type="secondary" className="min-w-0 flex-1" ellipsis={{ tooltip: getRootCauseReviewImportSuggestion(feedback) }}>
                          <span className="font-medium">导入原文建议：</span>
                          {getRootCauseReviewImportSuggestion(feedback)}
                        </Typography.Text>
                        <Button
                          type="link"
                          size="small"
                          className="!h-auto shrink-0 !px-0 !py-0 text-xs"
                          onClick={() => {
                            setRootCauseReviewTouched(true)
                            setRootCauseReview(getRootCauseReviewImportSuggestion(feedback) || '')
                          }}
                        >
                          引用建议 →
                        </Button>
                      </div>
                    ) : null}
                    <Input.TextArea
                      rows={3}
                      placeholder={getRootCauseReviewEditorPlaceholder(feedback)}
                      maxLength={ROOT_CAUSE_REVIEW_MAX_LENGTH}
                      showCount
                      value={rootCauseReview}
                      onChange={(e) => {
                        setRootCauseReviewTouched(true)
                        setRootCauseReview(
                          e.target.value.slice(0, ROOT_CAUSE_REVIEW_MAX_LENGTH),
                        )
                      }}
                    />
                  </>
                ) : (
                  <Descriptions
                    column={1}
                    size="small"
                    bordered
                    items={[
                      {
                        key: 'manual',
                        label: '根因排查',
                        children: getRootCauseReviewDraftDisplay(feedback) || '—' },
                    ]}
                  />
                )}
              </div>
            </div>
          </div>

          <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">优化建议</span></div>
            <div className="sub-section-box">
              <div className="sub-section-label">
                <span>自动生成</span>
                <AutoOptimizationSourceTag record={feedback} />
              </div>
              <Descriptions
                column={1}
                size="small"
                bordered
                items={[
                  {
                    key: 'product',
                    label: '产品/技术优化（自动）',
                    children: feedback.optimizationProduct?.trim() || '—' },
                  ...(optimizationServiceText
                    ? [
                        {
                          key: 'service',
                          label: '服务/流程改进（自动）',
                          children: optimizationServiceText },
                      ]
                    : []),
                ]}
              />

              {canEdit ? (
                <div className="mt-3 flex flex-col gap-3">
                  {!isPostUseLibrary ? (
                    <div>
                      <div className="sub-section-label">人工复核</div>
                      {/* 2026-11-25 拍板：双标记行——纳入听音（二态单向闩锁）× 讨论状态（三态单向）。
                          勾选仅本地态，随「保存」落库即锁；标记对所有人可见（非个人态）。
                          2026-11-26 修正：形态骨架只看已保存态（feedback.discussionStatus）——
                          勾选后立即显示的必须是「勾着的 Checkbox」，而不是终态 Tag（视觉与实际生效一致）；保存前可再点取消反悔。 */}
                      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md bg-ink-50/60 px-2.5 py-1.5">
                        {feedback.listeningReviewed ? (
                          <Tag color="success" className="!m-0">纳入听音</Tag>
                        ) : (
                          <Tooltip title="确认纳入听音后不可取消">
                            <Checkbox
                              checked={listeningReviewed}
                              onChange={(event) => setListeningReviewed(event.target.checked)}
                            >
                              纳入听音
                            </Checkbox>
                          </Tooltip>
                        )}
                        {savedDiscussionStatus === 'done' ? (
                          <Tag color="success" className="!m-0">已讨论</Tag>
                        ) : savedDiscussionStatus === 'pending' ? (
                          <>
                            <Tag color="processing" className="!m-0">待讨论</Tag>
                            <Tooltip title="确认已讨论后不可回退">
                              <Checkbox
                                checked={discussionStatus === 'done'}
                                onChange={(event) => {
                                  setDiscussionStatus(event.target.checked ? 'done' : 'pending')
                                }}
                              >
                                已讨论
                              </Checkbox>
                            </Tooltip>
                          </>
                        ) : (
                          <Tooltip title="标记待讨论后不可取消，讨论完成可推进为已讨论">
                            <Checkbox
                              checked={discussionStatus === 'pending'}
                              onChange={(event) => {
                                setDiscussionStatus(event.target.checked ? 'pending' : '')
                              }}
                            >
                              待讨论
                            </Checkbox>
                          </Tooltip>
                        )}
                        <Typography.Text type="secondary" className="text-xs">
                          标记对所有人可见
                          {(savedDiscussionStatus !== discussionStatus
                            || (!feedback.listeningReviewed && listeningReviewed)) && (
                            <span className="ml-1 text-brand-600">（未保存）</span>
                          )}
                        </Typography.Text>
                      </div>
                      <Form layout="vertical">
                        <Form.Item label="产品组优化建议" className="!mb-3">
                          <Input.TextArea
                            rows={2}
                            placeholder="默认为空"
                            maxLength={DETAIL_OPTIMIZATION_TEXT_MAX_LENGTH}
                            showCount
                            value={productGroupOptimization}
                            onChange={(e) => {
                              setProductGroupOptimization(
                                e.target.value.slice(0, DETAIL_OPTIMIZATION_TEXT_MAX_LENGTH),
                              )
                            }}
                          />
                        </Form.Item>
                        <Form.Item label="设计师优化建议" className="!mb-0">
                          <Input.TextArea
                            rows={2}
                            placeholder="默认为空"
                            maxLength={DETAIL_OPTIMIZATION_TEXT_MAX_LENGTH}
                            showCount
                            value={designerOptimization}
                            onChange={(e) => {
                              setDesignerOptimization(
                                e.target.value.slice(0, DETAIL_OPTIMIZATION_TEXT_MAX_LENGTH),
                              )
                            }}
                          />
                        </Form.Item>
                      </Form>
                    </div>
                  ) : null}
                </div>
              ) : (
                <>
                  {!isPostUseLibrary
                    && (hasDetailOptimizationContent(feedback)
                      || feedback.listeningReviewed
                      || normalizeDiscussionStatus(feedback.discussionStatus)) && (
                    <div className="mt-4">
                      <div className="sub-section-label">人工复核</div>
                      {/* E1：标记存在但建议内容为空时，人工复核区仍需渲染标记（否则只读用户看不到已落库标记） */}
                      {(feedback.listeningReviewed
                        || normalizeDiscussionStatus(feedback.discussionStatus)) && (
                        <div className="mb-2 flex flex-wrap items-center gap-1.5">
                          {feedback.listeningReviewed ? (
                            <Tag color="success" className="!m-0">纳入听音</Tag>
                          ) : null}
                          {discussionStatus === 'pending' ? (
                            <Tag color="processing" className="!m-0">待讨论</Tag>
                          ) : null}
                          {discussionStatus === 'done' ? (
                            <Tag color="success" className="!m-0">已讨论</Tag>
                          ) : null}
                        </div>
                      )}
                      {hasDetailOptimizationContent(feedback) && (
                        <Descriptions
                          column={1}
                          size="small"
                          bordered
                          items={[
                            ...(feedback.productGroupOptimization?.trim()
                              ? [
                                  {
                                    key: 'productGroup',
                                    label: '产品组优化建议',
                                    children: feedback.productGroupOptimization.trim() },
                                ]
                              : []),
                            ...(feedback.designerOptimization?.trim()
                              ? [
                                  {
                                    key: 'designer',
                                    label: '设计师优化建议',
                                    children: feedback.designerOptimization.trim() },
                                ]
                              : []),
                          ]}
                        />
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          <ObservationCard
            feedback={feedback}
            canEdit={canEdit}
            recordDataSource={isPostUseLibrary ? 'post_use_rating' : (feedback?.dataSourceType || 'complaint_ticket')}
          />

          {/* 会议待办（评价态暂不展示，2026-11-01 拍板） */}
          {!isPostUseLibrary ? (
          <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">
              <span className="inline-flex flex-wrap items-center gap-2">
                <span className="shrink-0">会议待办</span>
                <Tooltip title="客诉复盘后的跟进事项，与「确立举措」分开维护。">
                  <Typography.Text type="secondary" className="cursor-help text-xs">
                    ⓘ
                  </Typography.Text>
                </Tooltip>
              </span>
            </span></div>
            {canEdit ? (
              <div className="space-y-3">
                {ticketTodoIncoming.map((row) => (
                  <div key={`${row.hostRecordId}::${row.itemId}`} className="rounded-md border border-ink-100 bg-ink-50/50 p-2">
                    <div className="flex items-start gap-2">
                      <TicketTodoStatusTag className="mt-0.5" resolution={row.resolution} />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm">{row.text}</div>
                        <Typography.Text type="secondary" className="mt-1 block text-xs">
                          来自工单 {row.hostTicketId || '—'} · 负责人：{formatTicketTodoAssigneeLabel(row)}
                        </Typography.Text>
                      </div>
                      <Button
                        type="link"
                        size="small"
                        disabled={saving}
                        onClick={() =>
                          setTicketTodoIncoming((prev) =>
                            prev.filter(
                              (item) =>
                                !(item.hostRecordId === row.hostRecordId && item.itemId === row.itemId),
                            ),
                          )
                        }
                      >
                        取消关联
                      </Button>
                    </div>
                  </div>
                ))}
                {ticketTodoItems.map((item, index) => {
                  const openItem = isTicketTodoOpen(item)
                  const itemDisabled = saving || !openItem
                  const assigneeIds = normalizeTicketTodoAssignees(item).map((person) => person.userId)
                  return (
                  <div key={item.id} className="rounded-md border border-ink-100 p-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Select
                        className="w-[140px] shrink-0"
                        value={getTicketTodoResolution(item)}
                        disabled={saving || !openItem}
                        options={
                          openItem
                            ? TICKET_TODO_MANUAL_RESOLUTION_SELECT_OPTIONS
                            : TICKET_TODO_RESOLUTION_SELECT_OPTIONS
                        }
                        onChange={(resolution) => {
                          if (resolution === 'converted_to_action') return
                          const next = [...ticketTodoItems]
                          next[index] = applyTicketTodoResolutionToItem(item, resolution)
                          setTicketTodoItems(next)
                        }}
                      />
                      <Select
                        className="min-w-[200px] flex-1"
                        mode="multiple"
                        placeholder="负责人"
                        showSearch
                        filterOption={userOptionFilterOption}
                        allowClear
                        maxTagCount="responsive"
                        disabled={itemDisabled || !todoAssigneeOptions.length}
                        value={assigneeIds}
                        options={todoAssigneeOptions}
                        onChange={(values) => {
                          const assignees = (values || []).map((userId) => {
                            const option = todoAssigneeOptions.find((o) => o.value === userId)
                            return { userId, username: option?.username || userId }
                          })
                          const next = [...ticketTodoItems]
                          next[index] = applyTicketTodoAssigneeScalars(item, assignees)
                          setTicketTodoItems(next)
                        }}
                      />
                      <Button
                        type="text"
                        danger
                        icon={<DeleteOutlined />}
                        disabled={saving}
                        onClick={() => {
                          setTicketTodoItems(ticketTodoItems.filter((_, i) => i !== index))
                        }}
                      />
                    </div>
                    <Input.TextArea
                      className="mt-2"
                      autoSize={{ minRows: 1, maxRows: 3 }}
                      placeholder="输入待办内容"
                      maxLength={TICKET_TODO_TEXT_MAX_LENGTH}
                      value={item.text}
                      disabled={itemDisabled}
                      onChange={(event) => {
                        const next = [...ticketTodoItems]
                        next[index] = {
                          ...item,
                          text: event.target.value.slice(0, TICKET_TODO_TEXT_MAX_LENGTH) }
                        setTicketTodoItems(next)
                      }}
                    />
                  </div>
                  )
                })}
                <TicketTodoSelect
                  productKey={feedback.productKey || feedback.taxonomyKey}
                  currentTicketId={feedback.ticketId}
                  currentRecordId={feedback.id}
                  disabled={saving}
                  onSelect={(row) => {
                    const key = `${row.recordId}::${row.ticketTodoItemId}`
                    setTicketTodoIncoming((prev) => {
                      if (prev.some((item) => `${item.hostRecordId}::${item.itemId}` === key)) {
                        return prev
                      }
                      return [
                        ...prev,
                        {
                          hostRecordId: row.recordId,
                          hostTicketId: row.ticketId,
                          itemId: row.ticketTodoItemId,
                          text: row.text,
                          resolution: getTicketTodoResolution(row),
                          assignees: normalizeTicketTodoAssignees(row),
                          linkedTicketIds: [
                            ...normalizeTicketTodoLinkedTicketIds(row, row.ticketId),
                            feedback.ticketId,
                          ].filter(Boolean) },
                      ]
                    })
                  }}
                />
                <Button
                  type="dashed"
                  block
                  icon={<PlusOutlined />}
                  disabled={saving}
                  onClick={() =>
                    setTicketTodoItems([...ticketTodoItems, createEmptyTicketTodoItem()])
                  }
                >
                  添加待办
                </Button>
              </div>
            ) : ticketTodoItems.length || ticketTodoIncoming.length ? (
              <ul className="mb-0 list-none space-y-2 pl-0">
                {ticketTodoIncoming.map((row) => (
                  <li key={`${row.hostRecordId}::${row.itemId}`} className="rounded-md border border-ink-100 p-2 text-sm">
                    <div className="flex items-start gap-2">
                      <TicketTodoStatusTag className="mt-0.5" resolution={row.resolution} />
                      <span className={!isTicketTodoOpen(row) ? 'text-ink-400' : undefined}>
                        {row.text}
                      </span>
                    </div>
                    <Typography.Text type="secondary" className="mt-1 block pl-6 text-xs">
                      来自工单 {row.hostTicketId || '—'} · 负责人：{formatTicketTodoAssigneeLabel(row)}
                    </Typography.Text>
                  </li>
                ))}
                {ticketTodoItems.map((item) => (
                  <li key={item.id} className="rounded-md border border-ink-100 p-2 text-sm">
                    <div className="flex items-start gap-2">
                      <TicketTodoStatusTag className="mt-0.5" item={item} />
                      <span className={!isTicketTodoOpen(item) ? 'text-ink-400' : undefined}>
                        {item.text}
                      </span>
                    </div>
                    <Typography.Text type="secondary" className="mt-1 block pl-6 text-xs">
                      负责人：{formatTicketTodoAssigneeLabel(item)}
                    </Typography.Text>
                  </li>
                ))}
              </ul>
            ) : (
              <Typography.Text type="secondary">—</Typography.Text>
            )}
          </div>
          ) : null}

          {/* 确立举措（压轴独立卡，编辑/只读同构） */}
          <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">确立举措</span></div>
            {canEdit ? (
              <EstablishedActionFields
                productKey={feedback.productKey || feedback.taxonomyKey}
                actionId={actionId}
                establishedAction={establishedAction}
                establishedActionDetail={establishedActionDetail}
                actionSchedule={actionSchedule}
                linkedFromLibrary={linkedFromLibrary}
                establishedMode={establishedMode}
                selectedProductKey={newActionProductKey || undefined}
                disabled={saving}
                onSelect={(item) => {
                  setActionId(item.id)
                  setEstablishedAction(item.content)
                  setEstablishedActionDetail(item.detail || '')
                  setActionSchedule(getActionItemDisplayScheduleAt(item))
                  setLinkedFromLibrary(true)
                  // V3：库选 = 显式 library 模式（风险面①：显式记录，不再靠 actionId 推断）。
                  setEstablishedMode('library')
                  setNewActionProductKey(null)
                }}
                onClear={() => {
                  setActionId('')
                  setEstablishedAction('')
                  setEstablishedActionDetail('')
                  setActionSchedule('')
                  setLinkedFromLibrary(false)
                  setEstablishedMode(null)
                  setNewActionProductKey(null)
                }}
                onContentChange={setEstablishedAction}
                onDetailChange={setEstablishedActionDetail}
                onScheduleChange={setActionSchedule}
                onModeChange={(nextMode) => {
                  // V3：模式切换/落位通知——显式记录（含存量打开后用户切换的轨迹）。
                  setEstablishedMode(nextMode)
                }}
                onNewActionProductChange={(nextProductKey) => {
                  setNewActionProductKey(nextProductKey || null)
                }}
              />
            ) : (
              (getEstablishedActionDisplay(feedback) ||
                getEstablishedActionDetailDisplay(feedback) ||
                feedback.actionSchedule?.trim()) ? (
                <div className="space-y-2">
                  {getEstablishedActionDisplay(feedback) ? (
                    <div>
                      <Typography.Text type="secondary" className="mb-1 block text-xs">
                        举措内容
                      </Typography.Text>
                      <Typography.Paragraph className="!mb-0 whitespace-pre-wrap text-[13px] font-medium">
                        {getEstablishedActionDisplay(feedback)}
                      </Typography.Paragraph>
                    </div>
                  ) : null}
                  {getEstablishedActionDetailDisplay(feedback) ? (
                    <Collapse
                      ghost
                      className="[&_.ant-collapse-header]:!px-0 [&_.ant-collapse-content-box]:!px-0"
                      items={[
                        {
                          key: 'detail',
                          label: '举措详情',
                          children: (
                            <Typography.Paragraph className="!mb-0 whitespace-pre-wrap text-[13px]">
                              {getEstablishedActionDetailDisplay(feedback)}
                            </Typography.Paragraph>
                          ) },
                      ]}
                    />
                  ) : null}
                  {feedback.actionSchedule?.trim() ? (
                    <Typography.Text type="secondary" className="block text-xs">
                      排期：{getActionScheduleDisplay(feedback.actionSchedule)}
                    </Typography.Text>
                  ) : null}
                </div>
              ) : (
                <Typography.Text type="secondary">—</Typography.Text>
              )
            )}
          </div>

          {/* 举一反三（确立举措卡后·抽屉最末问题卡·蓝底突出——DESIGN-20261102 §5.1；仅工单态渲染） */}
          {!isPostUseLibrary ? (
            <GeneralizationCard feedback={feedback} canEdit={canEdit} />
          ) : null}

          <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">备注</span></div>
            {canEdit ? (
              <Input.TextArea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
            ) : (
              <Typography.Paragraph className="!mb-0 whitespace-pre-wrap">
                {note?.trim() || '—'}
              </Typography.Paragraph>
            )}
          </div>
        </div>

        {/* 3 · 工单分类 */}
        <div
          id={isPostUseLibrary ? 'rating-detail-classification' : 'ticket-detail-classification'}
          className="scroll-mt-2 drawer-section-gap"
        >
          <div className="section-title">
            {isPostUseLibrary ? '评价分类' : '工单分类'}
          </div>

          <div className="page-card-sm">
          {isPostUseLibrary ? (
            canEdit ? (
              <Form layout="vertical">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Form.Item
                    label={
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        用户旅程（一级）
                        <JourneySourceTag record={feedback} />
                      </span>
                    }
                    className="!mb-0"
                  >
                    <Select
                      value={journeyL1}
                      optionRender={renderDefinitionSelectOption}
                      options={[
                        { label: TAG_UNRECOGNIZED, value: '', title: '清空后保存为无法识别' },
                        ...(taxonomy?.journeys || []).map((journey) => {
                          const definition = resolveTagDefinition({
                            dimension: 'journey',
                            journeyL1: journey.label,
                            taxonomy })
                          return {
                            label: journey.label,
                            value: journey.label,
                            title: definition.body }
                        }),
                      ]}
                      onChange={(value) => {
                        setJourneyL1(value)
                        setJourneyL2('')
                      }}
                    />
                  </Form.Item>
                  <Form.Item label="用户旅程（二级）" className="!mb-0">
                    <Select
                      value={journeyL2}
                      disabled={!journeyL1}
                      optionRender={renderDefinitionSelectOption}
                      options={[
                        { label: TAG_UNRECOGNIZED, value: '', title: '清空后保存为无法识别' },
                        ...l2Options.map((child) => {
                          const definition = resolveTagDefinition({
                            dimension: 'journey',
                            journeyL1,
                            journeyL2: child.label,
                            taxonomy })
                          return {
                            label: child.label,
                            value: child.label,
                            title: definition.body }
                        }),
                      ]}
                      onChange={setJourneyL2}
                    />
                  </Form.Item>
                </div>
              </Form>
            ) : (
              <Descriptions column={1} size="small" bordered>
                <Descriptions.Item label="用户旅程">{journeyDisplay}</Descriptions.Item>
              </Descriptions>
            )
          ) : canEdit ? (
            <Form layout="vertical">
              <div className="grid gap-3 sm:grid-cols-2">
                <Form.Item
                  label={
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      请求场景
                      <RuleManualDimensionSourceTag
                        record={feedback}
                        dimension="requestScene"
                        title="请求场景来源（规则或人工）"
                      />
                    </span>
                  }
                  className="!mb-3"
                >
                  <Select
                    value={requestScene}
                    optionRender={renderDefinitionSelectOption}
                    options={[
                      { label: TAG_UNRECOGNIZED, value: '', title: '清空后保存为无法识别' },
                      ...mapTaxonomySelectOptions(taxonomy?.requestScenes, 'requestScene', taxonomy),
                    ]}
                    onChange={setRequestScene}
                  />
                </Form.Item>
                <Form.Item
                  label={
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      {isComplaintTicket(feedback) ? '问题类型（打标）' : '问题类型'}
                      <RuleManualDimensionSourceTag
                        record={feedback}
                        dimension="problemType"
                        title="问题类型来源（规则或人工）"
                      />
                    </span>
                  }
                  className="!mb-3"
                >
                  <Select
                    value={problemType}
                    optionRender={renderDefinitionSelectOption}
                    options={[
                      { label: TAG_UNRECOGNIZED, value: '', title: '清空后保存为无法识别' },
                      ...mapTaxonomySelectOptions(taxonomy?.problemTypes, 'problemType', taxonomy),
                    ]}
                    onChange={setProblemType}
                  />
                </Form.Item>
              </div>
              {isComplaintTicket(feedback) ? (
                <Form.Item label="问题分类（自定义）" className="!mb-3">
                  <Input
                    value={customProblemCategory}
                    maxLength={CUSTOM_PROBLEM_CATEGORY_MAX_LENGTH}
                    allowClear
                    placeholder="手动填写"
                    onChange={(event) => setCustomProblemCategory(event.target.value)}
                  />
                </Form.Item>
              ) : null}
              <div className="grid gap-3 sm:grid-cols-2">
                <Form.Item
                  label={
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      用户旅程（一级）
                      <JourneySourceTag record={feedback} />
                    </span>
                  }
                  className="!mb-3"
                >
                  <Select
                    value={journeyL1}
                    optionRender={renderDefinitionSelectOption}
                    options={[
                      { label: TAG_UNRECOGNIZED, value: '', title: '清空后保存为无法识别' },
                      ...(taxonomy?.journeys || []).map((j) => {
                        const def = resolveTagDefinition({
                          dimension: 'journey',
                          journeyL1: j.label,
                          taxonomy })
                        return { label: j.label, value: j.label, title: def.body }
                      }),
                    ]}
                    onChange={(value) => {
                      setJourneyL1(value)
                      setJourneyL2('')
                    }}
                  />
                </Form.Item>
                <Form.Item
                  label="用户旅程（二级）"
                  className="!mb-3"
                  extra={
                    <Typography.Text type="secondary" className="text-xs">
                      列表与导出中的「旅程标签」与此处二级环节一致；无二级时取一级。
                    </Typography.Text>
                  }
                >
                  <Select
                    value={journeyL2}
                    disabled={!journeyL1}
                    optionRender={renderDefinitionSelectOption}
                    options={[
                      { label: TAG_UNRECOGNIZED, value: '', title: '清空后保存为无法识别' },
                      ...l2Options.map((c) => {
                        const def = resolveTagDefinition({
                          dimension: 'journey',
                          journeyL1,
                          journeyL2: c.label,
                          taxonomy })
                        return { label: c.label, value: c.label, title: def.body }
                      }),
                    ]}
                    onChange={setJourneyL2}
                  />
                </Form.Item>
              </div>
              <Form.Item
                label={
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    用户情绪
                    <RuleManualDimensionSourceTag
                      record={feedback}
                      dimension="sentiment"
                      title="用户情绪来源（规则或人工）"
                    />
                  </span>
                }
                className="!mb-2"
              >
                <Select
                  value={sentiment}
                  optionRender={renderDefinitionSelectOption}
                  options={sentimentSelectOptions}
                  onChange={setSentiment}
                />
              </Form.Item>
              <Form.Item className="!mb-0">
                <Checkbox
                  checked={urgencyLevel === 'high'}
                  onChange={(e) => setUrgencyLevel(e.target.checked ? 'high' : 'none')}
                >
                  加急 / 催促
                </Checkbox>
                <Typography.Text type="secondary" className="ml-1 text-xs">
                  与主情绪独立；强调时效、催办或业务影响时可勾选
                </Typography.Text>
              </Form.Item>
            </Form>
          ) : (
            <div className="space-y-1.5">
              {[
                { key: 'requestScene', label: '请求场景', value: requestScene || TAG_UNRECOGNIZED },
                {
                  key: 'problemType',
                  label: isComplaintTicket(feedback) ? '问题类型（打标）' : '问题类型',
                  value: problemType || TAG_UNRECOGNIZED,
                },
                ...(isComplaintTicket(feedback)
                  ? [{ key: 'custom', label: '问题分类（自定义）', value: customProblemCategory || '—' }]
                  : []),
                { key: 'journey', label: '用户旅程', value: journeyDisplay },
                {
                  key: 'sentiment',
                  label: '用户情绪',
                  value: getSentimentDisplayLabel({ ...feedback, sentiment, urgencyLevel }),
                },
              ].map((row) => (
                <div key={row.key} className="flex items-baseline gap-2">
                  <Typography.Text type="secondary" className="w-28 shrink-0 text-xs">
                    {row.label}
                  </Typography.Text>
                  <Typography.Text className="min-w-0 flex-1 text-[13px]">
                    {row.value}
                  </Typography.Text>
                </div>
              ))}
            </div>
          )}

          {isComplaintTicket(feedback) ? (
            <div className="sub-section-divider" />
          ) : null}
          {isComplaintTicket(feedback) ? (
            <div className="sub-section-box">
              <div className="sub-section-label">投诉原因（终判）</div>
              <Descriptions column={1} size="small" bordered className="!mb-3">
                <Descriptions.Item label="一级（终判）">
                  {getComplaintCauseL1Final(feedback) || EMPTY_COMPLAINT_CAUSE_LABEL}
                </Descriptions.Item>
                <Descriptions.Item label="二级（终判）">
                  {feedback.complaintCauseL2Final?.trim() || EMPTY_COMPLAINT_CAUSE_LABEL}
                </Descriptions.Item>
                <Descriptions.Item label="三级（终判）">
                  {feedback.complaintCauseL3Final?.trim() || EMPTY_COMPLAINT_CAUSE_LABEL}
                </Descriptions.Item>
              </Descriptions>
              <Typography.Text type="secondary" className="mb-2 block text-xs">
                只读展示导入终判；开启「发起投诉原因复核」后填写拟复核三级与申请原因，保存后不改写终判，需管理员在「投诉原因复核」中同意后才会更新终判。
              </Typography.Text>
              {canEdit ? (
                <Form layout="vertical">
                  <Form.Item label="发起投诉原因复核" className="!mb-3">
                    <Switch
                      checked={complaintCauseReviewEnabled}
                      onChange={(checked) => {
                        setComplaintCauseReviewTouched(true)
                        setComplaintCauseReviewEnabled(checked)
                        if (!checked) {
                          setComplaintCauseL1Review('')
                          setComplaintCauseL2Review('')
                          setComplaintCauseL3Review('')
                          setComplaintCauseReviewReason('')
                        }
                      }}
                    />
                  </Form.Item>
                  {complaintCauseReviewEnabled ? (
                    <>
                  <Form.Item label="拟复核投诉原因（一/二/三级）" className="!mb-3">
                    <Cascader
                      className="w-full"
                      allowClear
                      changeOnSelect={false}
                      placeholder="默认为空，请选择"
                      options={getComplaintCauseCascaderOptions()}
                      value={
                        complaintCauseL1Review
                          ? [
                              complaintCauseL1Review,
                              ...(complaintCauseL2Review ? [complaintCauseL2Review] : []),
                              ...(complaintCauseL3Review ? [complaintCauseL3Review] : []),
                            ].filter(Boolean)
                          : []
                      }
                      onChange={(path) => {
                        setComplaintCauseReviewTouched(true)
                        const [l1 = '', l2 = '', l3 = ''] = Array.isArray(path) ? path : []
                        setComplaintCauseL1Review(String(l1 || ''))
                        setComplaintCauseL2Review(String(l2 || ''))
                        setComplaintCauseL3Review(String(l3 || ''))
                      }}
                      displayRender={(labels) => labels.join(' / ')}
                    />
                  </Form.Item>
                  <Form.Item label="申请复核原因" className="!mb-0">
                    <Input.TextArea
                      rows={2}
                      placeholder="请填写申请复核原因"
                      maxLength={COMPLAINT_CAUSE_REVIEW_REASON_MAX_LENGTH}
                      showCount
                      value={complaintCauseReviewReason}
                      onChange={(e) => {
                        setComplaintCauseReviewTouched(true)
                        setComplaintCauseReviewReason(
                          e.target.value.slice(0, COMPLAINT_CAUSE_REVIEW_REASON_MAX_LENGTH),
                        )
                      }}
                    />
                  </Form.Item>
                  {isComplaintCauseReviewManuallyMaintained(feedback) ? (
                    <Typography.Text type="secondary" className="mt-2 block text-xs">
                      已填写拟复核；重新打标默认保留此维度。审批同意前系统仍显示上方终判。
                    </Typography.Text>
                  ) : null}
                    </>
                  ) : null}
                </Form>
              ) : (
                <Descriptions column={1} size="small" bordered className="max-w-full">
                  <Descriptions.Item label="拟复核一级">
                    {complaintCauseL1Review || '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="拟复核二级">
                    {complaintCauseL2Review || '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="拟复核三级">
                    {complaintCauseL3Review || '—'}
                  </Descriptions.Item>
                  <Descriptions.Item label="申请复核原因">
                    {complaintCauseReviewReason || '—'}
                  </Descriptions.Item>
                </Descriptions>
              )}
            </div>
          ) : null}
          </div>
        </div>
      </div>
      <RecordConflictModal
        open={conflictOpen}
        ticketLabel={feedback.ticketId || feedback.id}
        entityLabel={isPostUseLibrary ? '评价' : '工单'}
        serverRecord={conflictServerRecord}
        draftRecord={buildDraftRecord()}
        onReloadLatest={handleReloadLatestAfterConflict}
        onForceSave={handleForceSaveAfterConflict}
        onCancel={() => setConflictOpen(false)}
        forceSaving={forceSaving}
        canForceSave={canEdit}
      />
      <HandlingOriginalTextModal
        open={handlingExpandOpen}
        onClose={() => setHandlingExpandOpen(false)}
        ticketId={feedback.ticketId || ''}
        text={isPostUseLibrary ? ratingOriginalText : handlingOriginalText}
      />
    </Drawer>
    {canDeleteTicket ? (
      <DeleteTicketConfirmModal
        open={deleteOpen}
        ticketId={feedback?.ticketId}
        confirming={deleting}
        onCancel={() => {
          if (!deleting) setDeleteOpen(false)
        }}
        onConfirm={handleDeleteTicket}
      />
    ) : null}
    </>
  )
}
