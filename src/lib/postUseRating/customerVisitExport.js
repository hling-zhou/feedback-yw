import * as XLSX from 'xlsx'
import { getActionItem } from '../actionItemClient.js'
import { normalizePostUseActionIds, postUseActionExportCells } from '../../domain/postUseActions.js'

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}

function normalizedKey(customerName, customerCode, productName) {
  const code = String(customerCode || '').trim()
  const name = String(customerName || '').trim()
  const product = String(productName || '').trim()
  return `${code ? `code:${code}` : `name:${name}`}\u0000${product}`
}

/**
 * 2026-12-19 设计 D30：清单按月分行后，同客户同产品每个月是一个独立条目，导出表的
 * 推荐分析段必须匹配「同月」的那一条（否则 8 月的回访会带上 7 月的低分次数）。
 * 回访记录的月份取 importMonth，为空时取 visitMonth。
 * @param {{ importMonth?: string, visitMonth?: string }} visit
 */
function visitMonthOf(visit) {
  return String(visit.importMonth || visit.visitMonth || '').trim().slice(0, 7)
}

/**
 * @typedef {Object} VisitRecord
 * @property {string} [id]
 * @property {string} [importMonth]
 * @property {string} [visitMonth]
 * @property {string} [customerName]
 * @property {string} [customerCode]
 * @property {string} [loginAccountName]
 * @property {string} [productName]
 * @property {string} [assigneeName]
 * @property {string} [scoreSource]
 * @property {string} [originalTicketId]
 * @property {string} [userFeedbackText] 客户反馈（导入列「客户反馈」，2026-11-10 导出列对齐补声明）
 * @property {string} [visitResult]
 * @property {string} [internalConclusion]
 * @property {string} [internalEvaluationDetail]
 * @property {string} [remark]
 * @property {string} [actionId]
 * @property {string[]} [actionIds]
 * @property {string} [optimizationProduct] 产品/技术优化（自动生成，2026-11-19）
 * @property {string} [optimizationService] 服务/流程改进（自动生成，2026-11-19）
 */

/**
 * @typedef {Object} ActionItemInfo
 * @property {string} [content]
 * @property {string} [detail]
 * @property {string} [scheduleAt]
 */

/**
 * @param {VisitRecord[]} visitRecords
 * @param {Array<Record<string, *>>} [recommendations]
 * @param {Map<string, ActionItemInfo>} [actionItemMap]
 */
export function buildPostUseCustomerVisitRows(visitRecords, recommendations = [], actionItemMap = new Map()) {
  const list = visitRecords || []
  const baseKey = (item) => normalizedKey(item.customerName, item.customerCode, item.productName)
  /** 条目的月份（按月分行后恒为单月；无 importMonths 的条目视为不带月份约束） */
  const itemMonth = (item) => String((item.importMonths || [])[0] || item.importMonth || '').trim().slice(0, 7)
  /** 客户 × 产品 → 该组合下的条目（保持传入顺序） */
  const recMap = new Map()
  /** 客户 × 产品 × 月份 → 条目（D30 月份精确匹配） */
  const recMapByMonth = new Map()
  for (const item of recommendations || []) {
    const key = baseKey(item)
    if (!recMap.has(key)) recMap.set(key, [])
    recMap.get(key).push(item)
    const month = itemMonth(item)
    if (month && !recMapByMonth.has(`${key}\u0000${month}`)) {
      recMapByMonth.set(`${key}\u0000${month}`, item)
    }
  }

  /**
   * 匹配顺序（D30）：① 回访月份 × 条目月份精确匹配；② 回访无月份或该月无条目时，退回
   * 「客户 × 产品」下第一条不带月份的旧形态条目（兼容未按月分行的调用方）。
   */
  const matchRecommendation = (visit) => {
    const key = baseKey(visit)
    const month = visitMonthOf(visit)
    if (month) {
      const exact = recMapByMonth.get(`${key}\u0000${month}`)
      if (exact) return exact
    }
    return (recMap.get(key) || []).find((item) => !itemMonth(item)) || null
  }

  return list.map((visit) => {
    const matched = matchRecommendation(visit)
    const actions = postUseActionExportCells(visit, actionItemMap)
    // 2026-11-10 用户拍板：导出列按《省代表回访-导出字段.xlsx》21 列序对齐——
    // 模板段（数据月份→备注）+ 抽屉人工段（确立举措/举措详情/排期）+ 推荐分析段（建议触发类型→涉及渠道）。
    // 客户反馈列内容 = 导入列表中的「客户反馈」列（userFeedbackText）。
    // 移除列：集团名称（模板可选列非导出列）、建议回访原因、动态 客户原话N/低分原因N（需求文件无）。
    /** @type {Record<string, string | number>} */
    const row = {
      数据月份: visit.importMonth || visit.visitMonth || '',
      客户名称: visit.customerName || '',
      客户编码: visit.customerCode || '',
      登录账号名称: visit.loginAccountName || '',
      产品名称: visit.productName || '',
      // 12-19 设计 §3.1：工单号有值即输出，不再按 scoreSource 门控
      相应投诉工单: visit.originalTicketId || '',
      客户反馈: visit.userFeedbackText || '',
      回访结果: visit.visitResult || '',
      内部评估: visit.internalEvaluationDetail || visit.internalConclusion || '',
      经办人: visit.assigneeName || '',
      备注: visit.remark || '',
      确立举措: actions.content,
      举措详情: actions.detail,
      排期: actions.schedule,
      建议触发类型: matched?.triggerType || '',
      '7分以下总次数': matched?.lowScoreLt7Count || 0,
      '7分以下分布': matched?.scoreBreakdown || '',
      原话命中条数: matched?.quoteCount || 0,
      低分原因命中条数: matched?.reasonCount || 0,
      最近反馈时间: matched?.latestFeedbackAt || '',
      涉及渠道: (matched?.channels || []).filter(Boolean).join('；'),
      // 2026-11-19 优化建议（自动生成）导出列（末位；导入不回导——额外列解析天然跳过）
      '产品/技术优化（自动）': String(visit.optimizationProduct || ''),
      '服务/流程改进（自动）': String(visit.optimizationService || ''),
    }
    return row
  })
}

/**
 * 批量拉取 action items（对 actionId 非空的行并发拉取）。
 *
 * @param {VisitRecord[]} visitRecords
 * @returns {Promise<Map<string, ActionItemInfo>>}
 */
export async function fetchActionItemsForVisitExport(visitRecords = []) {
  const actionIds = [...new Set(visitRecords.flatMap((visit) =>
    normalizePostUseActionIds(visit.actionIds, visit.actionId)))]

  if (!actionIds.length) return new Map()

  const results = await Promise.allSettled(
    actionIds.map((id) => getActionItem(id)),
  )

  const map = new Map()
  results.forEach((result, index) => {
    if (result.status === 'fulfilled' && result.value) {
      map.set(actionIds[index], result.value)
    }
  })
  return map
}

/**
 * 下载省代表回访 Excel（含抽屉人工输入结果：确立举措/举措详情/排期）。
 * 异步拉取 action_item 后生成 Excel。
 *
 * @param {VisitRecord[]} visitRecords
 * @param {Array<Record<string, *>>} [recommendations]
 * @param {string} [scopeLabel]
 */
export async function downloadPostUseCustomerVisitExcel(
  visitRecords,
  recommendations,
  scopeLabel = '当前范围',
) {
  const actionItemMap = await fetchActionItemsForVisitExport(visitRecords || [])
  const rows = buildPostUseCustomerVisitRows(visitRecords, recommendations, actionItemMap)
  const sheet = XLSX.utils.json_to_sheet(
    rows.length ? rows : [{ 提示: '当前范围内暂无省代表回访原单' }],
  )
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, '省代表回访')
  const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  const datePart = new Date().toISOString().slice(0, 10)
  const safeScope = String(scopeLabel || '当前范围').replace(/[\\/:*?"<>|]+/g, '-')
  triggerDownload(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    `省代表回访-${safeScope}-${datePart}.xlsx`,
  )
}
