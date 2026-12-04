import { topicRequestErrorMessage } from './customTopic.js'
import { generateTopicReportBrief } from './generateReport.js'
import { loadRecordsForTopicPeriod, periodFromSnapshot } from './period.js'
import { countTopicRecommendExclusions, filterRecordsForTopicRecommend } from './recommendScope.js'
import { saveTopicReport } from './store.js'

/** @type {Set<string>} */
const inflightIds = new Set()

export function isTopicReportJobRunning(reportId) {
  return inflightIds.has(String(reportId || ''))
}

/**
 * @param {object} report
 * @param {object} [patch]
 */
export function withReportStatus(report, patch = {}) {
  return {
    ...report,
    ...patch,
    updatedAt: new Date().toISOString(),
  }
}

/**
 * 后台生成简报并回写报告。同一 id 不会并行跑两次。
 * @param {{
 *   adapter: object,
 *   settings?: object,
 *   report: object,
 *   records?: object[],
 * }} input
 */
export async function runTopicReportJob(input) {
  const report = input?.report
  const id = String(report?.id || '')
  if (!id || !input.adapter) return report
  if (inflightIds.has(id)) return report
  inflightIds.add(id)
  try {
    const period = periodFromSnapshot(report.period)
    const loaded = Array.isArray(input.records) && input.records.length
      ? input.records
      : await loadRecordsForTopicPeriod(input.adapter, period)
    // 12-04 口径统一（用户拍板方向 A）：custom 与 recommended 同判据——
    // 用后即评丢「10 分且无负面反馈」，投诉/咨询保留。此前 custom 分支全量直灌，
    // 正常业务退订（满分好评）污染问题分析（先例：退订专题 4299 条里 95% 是
    // 10 分正常退订，top1 问题类型被 666 条工单的小样本打标冒充）。
    const records = filterRecordsForTopicRecommend(loaded)
    // P0-① 样本口径卡：过滤前后差值随 brief 落库（报告头透明呈现，判据单源 keepRecordForTopicRecommend）
    const scopeExclusions = countTopicRecommendExclusions(loaded)
    const brief = await generateTopicReportBrief({
      adapter: input.adapter,
      settings: input.settings,
      topic: report.topic,
      records,
      period,
      periodLabel: report.period?.label || period.label,
      supplements: report.supplements || report.brief?.supplements || [],
      scopeExclusions,
    })
    const next = withReportStatus(report, {
      brief,
      status: 'ready',
      error: '',
    })
    await saveTopicReport(input.adapter, next)
    return next
  } catch (err) {
    const next = withReportStatus(report, {
      status: 'failed',
      error: topicRequestErrorMessage(err, '生成报告失败'),
    })
    try {
      await saveTopicReport(input.adapter, next)
    } catch {
      // keep failed object for caller
    }
    return next
  } finally {
    inflightIds.delete(id)
  }
}
