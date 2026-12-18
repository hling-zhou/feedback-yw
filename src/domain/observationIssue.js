/**
 * 留观问题（Observation Issue）领域模型 —— 枚举、构建器与校验。
 * @see docs/DESIGN-20261031-1.md §2 数据模型、§3.2 判定依据
 */

import { randomId } from '../lib/randomId.js'

/** @typedef {'watching' | 'promoted' | 'archived'} ObservationIssueStatus */

/** @typedef {'confirmed' | 'pending_suggest' | 'dismissed'} ObservationLinkStatus */

/** @typedef {'manual' | 'auto_match' | 'auto_anchor'} ObservationLinkSource */

/** @typedef {'' | 'high' | 'medium' | 'low'} ObservationMatchConfidence */

/** @typedef {'complaint_ticket' | 'consultation_ticket' | 'post_use_rating'} ObservationRecordDataSource */

/**
 * @typedef {Object} ObservationIssue
 * @property {string} id
 * @property {string} productKey
 * @property {string} productName
 * @property {ObservationIssueStatus} status
 * @property {string} title
 * @property {string} summary - 问题描述（≤100 字，人工主锚点）
 * @property {number} occurrenceCount - 冗余计数；links(confirmed) 为真源
 * @property {string} firstSeenAt
 * @property {string} lastSeenAt
 * @property {{ keywords?: string[], notes?: string, promotedTo?: { actionItemId?: string, promotedAt?: string, promotedBy?: string } }} [payload]
 * @property {string} createdBy
 * @property {string} createdAt
 */

/**
 * @typedef {Object} ObservationIssueLink
 * @property {string} id
 * @property {string} issueId
 * @property {string} recordId
 * @property {ObservationRecordDataSource} recordDataSource
 * @property {string} ticketId
 * @property {ObservationLinkStatus} linkStatus
 * @property {ObservationLinkSource} linkSource
 * @property {ObservationMatchConfidence} matchConfidence
 * @property {string} matchReason
 * @property {string} matchedExcerpt
 * @property {string} proposedAt
 * @property {string} reviewedBy
 * @property {string} reviewedAt
 * @property {string} createdAt
 * @property {string} [issueTitle] - 仅 listLinksByRecord 联查带回（抽屉显示用），其他查询无此字段
 * @property {string} [issueSummary] - 仅 listLinksByRecord 联查带回，同上
 */

/** @type {ObservationIssueStatus[]} */
export const OBSERVATION_ISSUE_STATUSES = ['watching', 'promoted', 'archived']

/** @type {Record<ObservationIssueStatus, string>} */
export const OBSERVATION_ISSUE_STATUS_LABELS = {
  watching: '观察中',
  promoted: '已升级',
  archived: '已关闭',
}

/**
 * 状态图表色（对齐会议待办语义：进行中琥珀 / 转化绿 / 终态灰）。
 * @type {Record<ObservationIssueStatus, string>}
 */
export const OBSERVATION_ISSUE_CHART_COLORS = {
  watching: '#F59E0B',
  promoted: '#22C55E',
  archived: '#94A3B8',
}

/** @type {ObservationLinkStatus[]} */
export const OBSERVATION_LINK_STATUSES = ['confirmed', 'pending_suggest', 'dismissed']

/** @type {Record<ObservationLinkStatus, string>} */
export const OBSERVATION_LINK_STATUS_LABELS = {
  confirmed: '已确认',
  pending_suggest: '待复核',
  dismissed: '已否决',
}

/** @type {ObservationLinkSource[]} */
export const OBSERVATION_LINK_SOURCES = ['manual', 'auto_match', 'auto_anchor']

/** @type {Record<ObservationLinkSource, string>} */
export const OBSERVATION_LINK_SOURCE_LABELS = {
  manual: '人工',
  auto_match: '自动判别',
  auto_anchor: '锚点',
}

/** @type {Array<'high' | 'medium' | 'low'>} */
export const OBSERVATION_MATCH_CONFIDENCES = ['high', 'medium', 'low']

/** @type {Record<'high' | 'medium' | 'low', string>} */
export const OBSERVATION_MATCH_CONFIDENCE_LABELS = {
  high: '高',
  medium: '中',
  low: '低',
}

/** 问题描述上限（设计定稿：100 字） */
export const OBSERVATION_SUMMARY_MAX_LENGTH = 100

/** 关键词数量上限（表单校验与 schema 同源） */
export const OBSERVATION_KEYWORDS_MAX_ITEMS = 20

/** 单个关键词长度上限（表单校验与 schema 同源） */
export const OBSERVATION_KEYWORD_MAX_LENGTH = 32

/**
 * 关键词表单校验（Select mode="tags" 无内建长度限制，三个入口共用）。
 * 上限与 observationSchemas 的 keywords 约束同源，避免前后端各写一套。
 * 兼容 antd Form rules.validator 签名 (rule, value)；手动调用时 rule 传 null。
 * @param {unknown} _rule - antd validator 的 rule 参数，不使用
 * @param {string[] | undefined} value - 关键词数组
 * @returns {Promise<void>}
 */
export async function validateObservationKeywords(_rule, value) {
  const list = Array.isArray(value) ? value : []
  if (list.length > OBSERVATION_KEYWORDS_MAX_ITEMS) {
    throw new Error(`关键词最多 ${OBSERVATION_KEYWORDS_MAX_ITEMS} 个`)
  }
  const tooLong = list.find((k) => String(k || '').trim().length > OBSERVATION_KEYWORD_MAX_LENGTH)
  if (tooLong) {
    throw new Error(`单个关键词不能超过 ${OBSERVATION_KEYWORD_MAX_LENGTH} 字：「${tooLong.slice(0, 12)}…」`)
  }
}

/**
 * 「最近出现」展示：lastSeenAt 是关联记录的数据周期 'YYYY-MM'（2026-12-17 口径），
 * 直接原样显示，不经 formatLocalDate——new Date('2026-07') 按 UTC 月初解析，
 * 西时区会退到上个月末。兼容迁移前的 ISO 时刻（显示到日），避免旧数据空白。
 * @param {string | null | undefined} lastSeenAt
 * @returns {string} 形如 '2026-07'；空值返 ''
 */
export function formatObservationLastSeen(lastSeenAt) {
  const v = String(lastSeenAt || '').trim()
  if (!v) return ''
  if (/^\d{4}-\d{2}$/.test(v)) return v
  // 迁移前的 ISO 时刻兜底：取前 10 位日期（存量已由一次性迁移覆盖，此分支仅防御）
  const m = /^(\d{4}-\d{2})-\d{2}/.exec(v)
  return m ? m[1] : v
}

/** 依据标签 dedupe 键（UNIQUE(issue_id, record_id) 的应用层镜像，供校验提示） */
export const OBSERVATION_LINK_DEDUPE_HINT = '同一条记录与同一留观问题只能有一条关联'

/**
 * @param {unknown} value
 * @returns {value is ObservationIssueStatus}
 */
export function isObservationIssueStatus(value) {
  return OBSERVATION_ISSUE_STATUSES.includes(/** @type {ObservationIssueStatus} */ (value))
}

/**
 * @param {unknown} value
 * @returns {value is ObservationLinkStatus}
 */
export function isObservationLinkStatus(value) {
  return OBSERVATION_LINK_STATUSES.includes(/** @type {ObservationLinkStatus} */ (value))
}

/**
 * @param {unknown} value
 * @returns {value is ObservationRecordDataSource}
 */
export function isObservationRecordDataSource(value) {
  return (
    value === 'complaint_ticket' ||
    value === 'consultation_ticket' ||
    value === 'post_use_rating'
  )
}

/**
 * 归一化留观 payload：keywords 去空去重、notes/promotedTo 透传。
 * @param {unknown} value
 * @returns {ObservationIssue['payload']}
 */
export function normalizeObservationPayload(value) {
  if (!value || typeof value !== 'object') return {}
  const raw = /** @type {Record<string, unknown>} */ (value)
  const out = /** @type {ObservationIssue['payload']} */ ({})
  if (Array.isArray(raw.keywords)) {
    out.keywords = raw.keywords
      .map((k) => String(k ?? '').trim())
      .filter(Boolean)
      .slice(0, 20)
  }
  if (typeof raw.notes === 'string' && raw.notes.trim()) out.notes = raw.notes.trim()
  // 兼容历史字符串形态（2026-11-25 生产实证）：promote 写入口曾用 json_set 传字符串参数，
  // 把 promotedTo 存成 JSON 字符串；新写入已是对象形态，此处兼容两种读法
  const promotedToRaw = typeof raw.promotedTo === 'string'
    ? parsePromotedToString(raw.promotedTo)
    : raw.promotedTo
  if (promotedToRaw && typeof promotedToRaw === 'object') {
    const p = /** @type {Record<string, unknown>} */ (promotedToRaw)
    out.promotedTo = {
      actionItemId: String(p.actionItemId ?? '').trim(),
      promotedAt: String(p.promotedAt ?? '').trim(),
      promotedBy: String(p.promotedBy ?? '').trim(),
    }
  }
  return out
}

/** @param {string} text */
function parsePromotedToString(text) {
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * 构建新留观问题（服务端/前端共用；id/createdAt 由调用方或此处补齐）。
 *
 * @param {{
 *   productKey?: string
 *   productName?: string
 *   title?: string
 *   summary?: string
 *   keywords?: string[]
 *   notes?: string
 *   createdBy?: string
 * }} input
 * @returns {{ issue: ObservationIssue, errors: string[] }}
 */
export function buildObservationIssueFromInput(input) {
  const errors = []
  const title = String(input?.title ?? '').trim()
  const summary = String(input?.summary ?? '').trim()
  const productName = String(input?.productName ?? '').trim()
  const productKey = String(input?.productKey ?? '').trim()
  if (!title) errors.push('问题标题不能为空')
  if (title.length > OBSERVATION_SUMMARY_MAX_LENGTH) {
    errors.push(`标题不能超过 ${OBSERVATION_SUMMARY_MAX_LENGTH} 字`)
  }
  if (!summary) errors.push('问题描述不能为空')
  if (summary.length > OBSERVATION_SUMMARY_MAX_LENGTH) {
    errors.push(`问题描述不能超过 ${OBSERVATION_SUMMARY_MAX_LENGTH} 字`)
  }
  if (!productName || !productKey) errors.push('产品不能为空')
  const issue = /** @type {ObservationIssue} */ ({
    id: randomId(),
    productKey,
    productName,
    status: 'watching',
    title,
    summary,
    occurrenceCount: 0,
    firstSeenAt: '',
    lastSeenAt: '',
    payload: normalizeObservationPayload({ keywords: input?.keywords, notes: input?.notes }),
    createdBy: String(input?.createdBy ?? '').trim(),
    createdAt: new Date().toISOString(),
  })
  return { issue, errors }
}

/**
 * 构建关联证据 link。
 *
 * @param {{
 *   issueId?: string
 *   recordId?: string
 *   recordDataSource?: string
 *   ticketId?: string
 *   linkStatus?: string
 *   linkSource?: string
 *   matchConfidence?: string
 *   matchReason?: string
 *   matchedExcerpt?: string
 *   proposedAt?: string
 *   reviewedBy?: string
 *   reviewedAt?: string
 * }} input
 * @returns {{ link: ObservationIssueLink, errors: string[] }}
 */
export function buildObservationLinkFromInput(input) {
  const errors = []
  const issueId = String(input?.issueId ?? '').trim()
  const recordId = String(input?.recordId ?? '').trim()
  if (!issueId) errors.push('issueId 不能为空')
  if (!recordId) errors.push('recordId 不能为空')

  const linkStatus = isObservationLinkStatus(input?.linkStatus) ? input.linkStatus : 'confirmed'
  const linkSource = OBSERVATION_LINK_SOURCES.includes(
    /** @type {ObservationLinkSource} */ (input?.linkSource),
  )
    ? /** @type {ObservationLinkSource} */ (input?.linkSource)
    : 'manual'

  if (linkStatus === 'pending_suggest' && !isObservationRecordDataSource(input?.recordDataSource)) {
    errors.push('自动建议必须携带记录数据来源（recordDataSource）')
  }

  const link = /** @type {ObservationIssueLink} */ ({
    id: randomId(),
    issueId,
    recordId,
    recordDataSource: isObservationRecordDataSource(input?.recordDataSource)
      ? input.recordDataSource
      : '',
    ticketId: String(input?.ticketId ?? '').trim(),
    linkStatus,
    linkSource,
    matchConfidence: OBSERVATION_MATCH_CONFIDENCES.includes(
      /** @type {'high' | 'medium' | 'low'} */ (input?.matchConfidence),
    )
      ? /** @type {ObservationMatchConfidence} */ (input?.matchConfidence)
      : '',
    matchReason: String(input?.matchReason ?? '').trim(),
    matchedExcerpt: String(input?.matchedExcerpt ?? '').trim(),
    proposedAt: String(input?.proposedAt ?? '').trim(),
    reviewedBy: String(input?.reviewedBy ?? '').trim(),
    reviewedAt: String(input?.reviewedAt ?? '').trim(),
    createdAt: new Date().toISOString(),
  })
  return { link, errors }
}
