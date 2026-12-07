import { topicRequestErrorMessage } from './customTopic.js'
import { generateTopicReportV2 } from './v2/generateReport.js'
import { deepReadTopicWithLlm } from './v2/llmDeepRead.js'
import { isLlmAvailable } from '../llmClient.js'
import { loadRecordsForTopicPeriod, periodFromSnapshot } from './period.js'
import { countTopicRecommendExclusions, filterRecordsForTopicRecommend } from './recommendScope.js'
import { saveTopicReport } from './store.js'
import { loadRecommendCache } from './recommendCache.js'
import { buildTracedCustomerIndex } from './tracedCustomers.js'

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
 * 12-05 V2 改造：产物从 brief 改为 reportV2（五段结构）。
 * 12-06 拍板（手动触发即深读）：LLM 可用时 job 内同步深读——用户「纳入分析/
 * 按系统数据重算」时标题/结论句即时落装，不再等月度调度器补；LLM 未配置或
 * 深读失败不阻断报告生成（规则层 V2 照常返回，零回归）。落装形态对齐调度器
 * 先例（topicReportV2Scheduler L92-100：cause.llm + 标题/结论句三段）。
 * 12-07 Wave0 T2.1：tracedIndex 由调用方注入（服务端复用 buildRecommendTracedCustomerIndex
 * 同源索引；前端经 HTTP 拉溯源清单构建）——报告链与推荐链同口径渠道排噪，
 * 「未传」仅剩测试/极旧调用方兜底（仅满分过滤），不再放行未溯源噪音。
 * @param {{
 *   adapter: object,
 *   settings?: object,
 *   report: object,
 *   records?: object[],
 *   tracedIndex?: import('./tracedCustomers.js').TracedCustomerIndex | null,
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
    // loaded 是自由形态记录数组（records 入参或加载产物）——any 注解放行过滤函数的类型联动
    // 12-07 Wave0 T2.1：tracedIndex 缺省时用「空索引对象」——推荐链同款诚实语义
    //（buildRecommendTracedCustomerIndex 恒返回对象；未建索引≠放行未溯源噪音，
    // 而是如实收缩样本）。显式传 null 的旧调用方维持 undefined 判定由调用方自查。
    const tracedIndex = input.tracedIndex
      ?? buildTracedCustomerIndex([]) // 空索引：非 callback 未溯源全剔，callback/工单保留
    const records = filterRecordsForTopicRecommend(/** @type {any} */ (loaded), tracedIndex)
    const scopeExclusions = countTopicRecommendExclusions(/** @type {any} */ (loaded))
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
        } else if (String(report.sourceRecommendationId || '').startsWith('llm:')) {
          // 12-06 死穴修复（部署端实证：深读 prompt 212 tokens 全空——LLM 人话标题
          // 走关键词重匹配必然归零，产出「无素材成功」的假报告）：LLM 卡缓存 miss
          // 不再静默回退重匹配——failed 可见优于空素材成功，报告如实报错人工可查。
          // 12-07 快照回退：报告落库时自带 sourceRecordIds 快照（上次缓存命中时写入）
          // → 用快照恢复指派集，重聚类不再废掉历史报告；无快照才报失效。
          const snap = Array.isArray(report.sourceRecordIds) ? report.sourceRecordIds.map(String).filter(Boolean) : []
          if (snap.length) {
            explicitRecordIds = snap
          } else {
            throw new Error('LLM 推荐专题的记录指派已失效（缓存被重建或清理），请重新从推荐面板纳入分析')
          }
        }
      } catch (err) {
        // 非 llm 卡的缓存读取失败 → 回退关键词匹配（报告不断供）
        if (String(report.sourceRecommendationId || '').startsWith('llm:')) throw err
      }
      // 12-07 快照写入：指派集来源是缓存卡（最新聚题）或快照回退，均写入报告对象——
      // 随 saveTopicReport 落库持久化，下次重算不依赖缓存存活。
      if (explicitRecordIds) report.sourceRecordIds = explicitRecordIds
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
    // 12-06 手动触发即深读 + 12-07 Wave1 ⑤四态可观测：深读结果不再是「有/无」二值，
    // 落装 deepReadState ∈ applied/failed/unavailable/invalid_output + deepReadError——
    // 「成功但产物全非法」「失败但静默」从此可观测（12-06 部署端排障两轮才定位的教训）。
    // 报告不断供原则不变：四态任何一态，规则层 V2 照常落库。
    const settings = /** @type {any} */ (input?.settings)
    if (isLlmAvailable(settings)) {
      try {
        const deep = await deepReadTopicWithLlm(reportV2, settings)
        if (deep) {
          reportV2.cause.llm = deep
          if (deep.title) {
            reportV2.conclusion.title = deep.title
            reportV2.conclusion.titlePolishedByLlm = true
          }
          if (deep.headline) reportV2.conclusion.headline = deep.headline
          reportV2.deepReadState = 'applied'
        } else {
          // 调用成功但产物全非法（或空引语护栏拦截）——如实标注，不冒充未配置
          reportV2.deepReadState = 'invalid_output'
        }
      } catch (err) {
        // 深读失败不阻断报告生成（快路径保持）——规则层 V2 照常落库，但失败可观测
        reportV2.deepReadState = 'failed'
        reportV2.deepReadError = String(err?.message || err)
        console.warn('[topic-report-job] LLM 深读失败，报告以规则层形态落装:', err?.message || err)
      }
    } else {
      reportV2.deepReadState = 'unavailable'
    }
    // 12-07 Wave3 ②（D3 拍板：全量版也深读）：LLM 卡 keywords 非空（闸门已过的
    // 出双版本资格）→ 用聚题学出的检索词扫近 6 个月全量产第二版本 reportV2Full——
    // 样本版答「这批人说什么」，全量版答「面上规模与数字」（两版对照参考，非精确答案）。
    const topicKeywords = Array.isArray(report.topic?.keywords)
      ? report.topic.keywords.map(String).filter(Boolean)
      : []
    if (topicKeywords.length) {
      try {
        const fullVersion = /** @type {any} */ (await generateTopicReportV2({
          adapter: input.adapter,
          topic: report.topic,
          records,
          period,
          periodLabel: report.period?.label || period.label,
          keywordsMode: true,
        }))
        // 全量版同款四态深读（D3：全量版也深读）
        if (isLlmAvailable(settings)) {
          try {
            const deepFull = await deepReadTopicWithLlm(fullVersion, settings)
            if (deepFull) {
              fullVersion.cause.llm = deepFull
              if (deepFull.title) {
                fullVersion.conclusion.title = deepFull.title
                fullVersion.conclusion.titlePolishedByLlm = true
              }
              if (deepFull.headline) fullVersion.conclusion.headline = deepFull.headline
              fullVersion.deepReadState = 'applied'
            } else {
              fullVersion.deepReadState = 'invalid_output'
            }
          } catch (err) {
            fullVersion.deepReadState = 'failed'
            fullVersion.deepReadError = String(err?.message || err)
          }
        } else {
          fullVersion.deepReadState = 'unavailable'
        }
        reportV2.reportV2Full = fullVersion
      } catch (err) {
        // 全量版失败不阻断样本版（报告不断供原则）——如实记录可观测
        reportV2.fullVersionError = String(err?.message || err)
        console.warn('[topic-report-job] 全量版生成失败，样本版照常落装:', err?.message || err)
      }
    }
    const next = withReportStatus(report, {
      reportV2,
      status: 'ready',
      error: '',
    })
    await saveTopicReport(/** @type {any} */ (input.adapter), next)
    return next
  } catch (err) {
    const next = withReportStatus(report, {
      status: 'failed',
      error: topicRequestErrorMessage(err, '生成报告失败'),
    })
    try {
      await saveTopicReport(/** @type {any} */ (input.adapter), next)
    } catch {
      // keep failed object for caller
    }
    return next
  } finally {
    inflightIds.delete(id)
  }
}
