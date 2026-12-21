import * as XLSX from 'xlsx'

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`
  a.click()
  URL.revokeObjectURL(url)
}

/**
 * @param {Array<{
 *   importMonths?: string[]
 *   customerName?: string
 *   customerCode?: string
 *   productName?: string
 *   triggerType?: string
 *   lowScoreLt7Count?: number
 *   scoreBreakdown?: string
 *   latestFeedbackAt?: string
 *   latestSurveyName?: string
 *   latestTouchpointPageName?: string
 *   channels?: string[]
 *   recommendedReason?: string
 *   quotes?: string[]
 *   reasons?: string[]
 *   feedbackReasons?: string[]
 *   feedbackReasonSummary?: string
 *   channel?: 'console' | 'sms'
 *   scenes?: string[]
 * }>} recommendations
 */
export function buildPostUseCallbackRecommendationRows(recommendations) {
  const list = recommendations || []

  return list.map((item) => {
    /** @type {Record<string, string | number>} */
    const row = {
      数据月份: (item.importMonths || []).filter(Boolean).join('、'),
      客户名称: item.customerName || '',
      客户编码: item.customerCode || '',
      产品名称: item.productName || '',
      建议触发类型: item.triggerType || '',
      '7分以下总次数': item.lowScoreLt7Count || 0,
      '7分以下分布': item.scoreBreakdown || '',
      最近反馈时间: item.latestFeedbackAt || '',
      涉及渠道: (item.channels || []).filter(Boolean).join('；'),
      反馈原因: item.feedbackReasonSummary || '',
    }
    row.建议回访原因 = item.recommendedReason || ''
    return row
  })
}

/**
 * @param {Array<{
 *   productName?: string
 *   originalTicketId?: string
 *   score?: number
 *   customerName?: string
 *   customerCode?: string
 *   dissatisfactionReason?: string
 * }>} rows
 */
export function buildPostUseCallbackNonTenRows(rows) {
  return (rows || []).map((item) => ({
    具体投诉产品: item.productName || '',
    原工单编号: item.originalTicketId || '',
    投诉整体服务评价: item.score ?? '',
    客户名称: item.customerName || '',
    集团客户编码: item.customerCode || '',
    不满原因: item.dissatisfactionReason || '',
    客户请求内容: item.customerRequest || '',
    问题原因: item.problemCause || '',
  }))
}

/**
 * 短信渠道 sheet 的行（2026-12-20 设计 D7 修订）：输入为独立的短信条目（channel 'sms'），
 * 字段与官网条目同构，只含短信记录——读通用字段，不再有 sms* 专属字段。
 * @param {Parameters<typeof buildPostUseCallbackRecommendationRows>[0]} smsEntries
 */
export function buildPostUseCallbackSmsRows(smsEntries) {
  return (smsEntries || []).map((item) => ({
    数据月份: (item.importMonths || []).filter(Boolean).join('、'),
    客户名称: item.customerName || '',
    客户编码: item.customerCode || '',
    产品名称: item.productName || '',
    建议触发类型: item.triggerType || '',
    短信低分次数: item.lowScoreLt7Count || 0,
    短信分数分布: item.scoreBreakdown || '',
    问卷场景: (item.scenes || []).filter(Boolean).join('；'),
    // 短信条目只含短信记录，条目级 feedbackReasonSummary 即短信反馈原因
    反馈原因: item.feedbackReasonSummary || '',
    建议回访原因: item.recommendedReason || '',
  }))
}

/**
 * @param {Parameters<typeof buildPostUseCallbackRecommendationRows>[0]} recommendations
 * @param {Parameters<typeof buildPostUseCallbackNonTenRows>[0]} callbackNonTenRows
 * @param {Parameters<typeof buildPostUseCallbackRecommendationRows>[0]} [smsEntries]
 */
export function buildPostUseCallbackWorkbook(recommendations, callbackNonTenRows, smsEntries = []) {
  const recommendationRows = buildPostUseCallbackRecommendationRows(recommendations)
  const callbackRows = buildPostUseCallbackNonTenRows(callbackNonTenRows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      recommendationRows.length ? recommendationRows : [{ 提示: '当前范围内暂无官网问卷类建议回访记录' }],
    ),
    '官网问卷类建议回访',
  )
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      callbackRows.length ? callbackRows : [{ 提示: '当前范围内暂无投诉回访非10分记录' }],
    ),
    '投诉回访非10分',
  )
  const smsRows = buildPostUseCallbackSmsRows(smsEntries)
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      smsRows.length ? smsRows : [{ 提示: '当前范围内暂无短信渠道建议回访记录' }],
    ),
    '短信渠道',
  )
  return wb
}

/**
 * @param {Parameters<typeof buildPostUseCallbackRecommendationRows>[0]} recommendations
 * @param {Parameters<typeof buildPostUseCallbackNonTenRows>[0]} callbackNonTenRows
 * @param {string} [scopeLabel]
 * @param {Parameters<typeof buildPostUseCallbackRecommendationRows>[0]} [smsEntries]
 */
export function downloadPostUseCallbackRecommendationsExcel(
  recommendations,
  callbackNonTenRows,
  scopeLabel = '当前范围',
  smsEntries = [],
) {
  const wb = buildPostUseCallbackWorkbook(recommendations, callbackNonTenRows, smsEntries)
  const buffer = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  const datePart = new Date().toISOString().slice(0, 10)
  const safeScope = String(scopeLabel || '当前范围').replace(/[\\/:*?"<>|]+/g, '-')
  triggerDownload(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    `建议回访-溯源清单-${safeScope}-${datePart}.xlsx`,
  )
}
