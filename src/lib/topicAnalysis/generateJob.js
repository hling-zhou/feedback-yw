import { topicRequestErrorMessage } from './customTopic.js'
import { generateTopicReportV2 } from './v2/generateReport.js'
import { loadRecordsForTopicPeriod, periodFromSnapshot } from './period.js'
import { countTopicRecommendExclusions, filterRecordsForTopicRecommend } from './recommendScope.js'
import { saveTopicReport } from './store.js'
import { loadRecommendCache } from './recommendCache.js'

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
 * 后台生成 V2 报告并回写。同一 id 不会并行跑两次。
 * 12-05 V2 改造：产物从 brief 改为 reportV2（五段结构），第三步 LLM 深读
 * 由月度调度器补齐（job 内不调 LLM——保持快路径，标题/结论句由调度式深读
 * 或后续手动触发落装）。
 * @param {{
 *   adapter: object,
 *   settings?: object,
 *   report: object,
 *   records?: object[],
 * }} input
 */
export async function runTopicReportJob(input) {
  // report 是自由形态业务对象（topic/period/sourceRecommendationId 等动态字段）——
  // any 注解放行属性访问（库内惯例，同 llmDeepRead settings 先例）
  const report = /** @type {any} */ (input?.report)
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
    // 用后即评丢「10 分且无负面反馈」，投诉/咨询保留。
    const records = filterRecordsForTopicRecommend(loaded)
    const scopeExclusions = countTopicRecommendExclusions(loaded)
    // 12-05 重设计接线：LLM 聚题卡（sourceRecommendationId 溯源）带 recordIds 时
    // 指派集直进报告——不走关键词重匹配（契合度从聚题端保真到报告端）
    let explicitRecordIds = null
    if (report.sourceRecommendationId) {
      try {
        // 推荐缓存是自由形态对象（cards/version 等动态字段）——any 注解访问
        const cache = /** @type {any} */ (await loadRecommendCache(input.adapter))
        const sourceCard = (cache?.cards || []).find((card) => card.id === report.sourceRecommendationId)
        if (Array.isArray(sourceCard?.recordIds) && sourceCard.recordIds.length) {
          explicitRecordIds = sourceCard.recordIds.map(String)
        }
      } catch {
        // 缓存读取失败 → 回退关键词匹配（报告不断供）
      }
    }
    // reportV2 是动态拼装对象（scopeExclusions 为本函数附加字段）——any 注解放行
    const reportV2 = /** @type {any} */ (await generateTopicReportV2({
      adapter: input.adapter,
      topic: report.topic,
      records,
      period,
      periodLabel: report.period?.label || period.label,
      ...(explicitRecordIds ? { explicitRecordIds } : {}),
    }))
    reportV2.scopeExclusions = scopeExclusions
    const next = withReportStatus(report, {
      reportV2,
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
