import { logAudit } from './audit.js'
import { storageRepository } from './storageRepository.js'
import { isLlmConfigured, resolveLlmApiKey, resolveLlmBaseUrl, resolveLlmModel } from './llmConfig.js'
import { createLlmTransport } from './enrichRunner.js'
import { setLlmTransport, resolveSettingsForLlm } from '../src/lib/llmClient.js'
import { generateTopicReportV2 } from '../src/lib/topicAnalysis/v2/generateReport.js'
import { deepReadTopicWithLlm } from '../src/lib/topicAnalysis/v2/llmDeepRead.js'
import { buildRollingMonthPeriod, currentYearMonth } from '../src/lib/topicAnalysis/period.js'
import { loadManagedProductCatalog } from '../src/storage/productCatalogStore.js'
import { getCatalogProducts } from '../src/lib/productCatalogLoader.js'
import { scopeTopicAnalysisRecords } from '../src/lib/productCatalog/analysisScope.js'
import { filterRecordsForTopicRecommend } from '../src/lib/topicAnalysis/recommendScope.js'
import { buildServerTracedCustomerIndex } from '../src/lib/topicAnalysis/tracedCustomers.js'
import { loadTopicReports, saveTopicReport } from '../src/lib/topicAnalysis/store.js'

/**
 * V2 专题报告月度深读调度器（12-05 拍板：③章深读走调度式生成，每月 1 号）。
 *
 * 骨架对齐 topicRecommendScheduler 先例：setTimeout 分段重挂（防 32 位溢出）+
 * meta 状态幂等 + 启动 catch-up 补跑 + 审计落库。
 *
 * 深读范围：既有专题报告（store.js reports 列表）逐个跑 generateTopicReportV2
 * （①②⑤规则层全量重算）+ LLM 深读（③机制假说 + 标题/结论句，LLM 未配置时
 * 如实留空不造假）。产物写回 report.reportV2 字段——与第一版 brief 隔离，
 * 入口切换（第四步）后前端消费。
 */
export const META_KEY_TOPIC_REPORT_V2_SCHED_STATE = 'topic_report_v2_schedule_state_v1'

/** @typedef {{ lastRunMonth: string, lastRunAt: string, lastResult: string, lastError?: string }} TopicReportV2ScheduleState */

/**
 * 下一次「每月 1 号 0 点」时刻（与 topicRecommendScheduler 同判据）。
 * @param {Date} now
 */
export function nextMonthlyRunAt(now) {
  const firstOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
  if (firstOfThisMonth.getTime() > now.getTime()) return firstOfThisMonth
  return new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0, 0)
}

/**
 * @returns {TopicReportV2ScheduleState | null}
 */
export function readReportV2ScheduleState() {
  try {
    const raw = storageRepository.getMeta(META_KEY_TOPIC_REPORT_V2_SCHED_STATE)
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

function writeReportV2ScheduleState(patch) {
  try {
    const prev = readReportV2ScheduleState() || {}
    storageRepository.putMeta(META_KEY_TOPIC_REPORT_V2_SCHED_STATE, {
      lastRunMonth: patch.lastRunMonth ?? prev.lastRunMonth ?? '',
      lastRunAt: patch.lastRunAt ?? prev.lastRunAt ?? '',
      lastResult: patch.lastResult ?? prev.lastResult ?? '',
      lastError: patch.lastError ?? '',
      ...patch,
    })
  } catch (err) {
    console.error('[topic-report-v2-scheduler] state 写入失败:', err?.message || err)
  }
}

/**
 * 单报告深读：generateTopicReportV2 规则层全量 + LLM 深读（可选）。
 * LLM 未配置 → cause.llm=null、conclusion.title 保持规则直拼（如实标注）。
 * @param {object} report
 */
async function deepReadSingleReport(report, settings) {
  const period = buildRollingMonthPeriod(6, new Date())
  const { listAllFeedbacks } = await import('../src/storage/feedbackStore.js')
  const all = await listAllFeedbacks(storageRepository, {
    fields: 'list',
    ...(period?.customFromMonth && period?.customToMonth
      ? { importMonthFrom: period.customFromMonth, importMonthTo: period.customToMonth }
      : {}),
  })
  await loadManagedProductCatalog(storageRepository)
  const scoped = scopeTopicAnalysisRecords(all, getCatalogProducts())
  // 12-07 Wave0 T2.1：报告链接入 tracedIndex 渠道排噪（与推荐链同口径单源）——
  // 此前不传索引走 C 分支（仅满分过滤），未溯源的官网/短信/选项类用后即评噪音
  // 全部漏进月度深读报告。
  const { postUseJiraRepository } = await import('./postUseJiraRepository.js')
  const tracedIndex = await buildServerTracedCustomerIndex({
    getMeta: (key) => storageRepository.getMeta(key),
    listJiraItems: () => postUseJiraRepository.list({ limit: 0 }),
  })
  const records = filterRecordsForTopicRecommend(scoped, tracedIndex)
  const next = await generateTopicReportV2({
    adapter: storageRepository,
    topic: report.topic,
    records,
    period,
    periodLabel: period.label,
  })
  // 12-07 Wave1 ⑤：四态可观测（与 generateJob 同款枚举单源）
  next.deepReadState = 'unavailable'
  if (settings) {
    try {
      const deep = await deepReadTopicWithLlm(next, settings)
      if (deep) {
        next.cause.llm = deep
        if (deep.title) {
          next.conclusion.title = deep.title
          next.conclusion.titlePolishedByLlm = true
        }
        if (deep.headline) next.conclusion.headline = deep.headline
        next.deepReadState = 'applied'
      } else {
        next.deepReadState = 'invalid_output'
      }
    } catch (err) {
      next.deepReadState = 'failed'
      next.deepReadError = String(err?.message || err)
      console.warn('[topic-report-v2-scheduler] LLM 深读失败，报告以规则层形态落装:', err?.message || err)
    }
  }
  return next
}

/**
 * 深读全量既有专题报告（一次调度周期内逐个跑）。
 * @param {{ trigger?: 'schedule' | 'catch-up' | 'manual' }} [options]
 * @returns {Promise<{ ok: boolean, reports?: number, llmApplied?: number, error?: string }>}
 */
export async function generateTopicReportV2Batch(options = {}) {
  const trigger = options.trigger || 'manual'
  const now = new Date()
  const runMonth = currentYearMonth(now)
  try {
    const reports = await loadTopicReports(storageRepository)
    if (!reports.length) {
      writeReportV2ScheduleState({ lastRunMonth: runMonth, lastRunAt: now.toISOString(), lastResult: 'ok', lastError: '' })
      return { ok: true, reports: 0, llmApplied: 0 }
    }
    let settings = null
    if (isLlmConfigured()) {
      try {
        // 顺序铁律（12-05 时序缺口修复）：setLlmTransport 必须先于 resolveSettingsForLlm——
        // resolve 内部读 llmSettingsOverride 判「服务端已配置」，注入晚于解析会走 apiFetch →
        // Node 进程无 localStorage → 静默 false → 深读静默跳过（部署端实报：LLM 已配置但未调）。
        setLlmTransport(createLlmTransport(), { llmServerConfigured: true })
        settings = await resolveSettingsForLlm({
          llmApiKey: resolveLlmApiKey(),
          llmBaseUrl: resolveLlmBaseUrl(),
          llmModel: resolveLlmModel(),
          llmServerConfigured: isLlmConfigured(),
        })
      } catch (err) {
        console.error('[topic-report-v2-scheduler] LLM 配置解析失败，本次走纯规则:', err?.message || err)
        settings = null
      }
    }
    let okCount = 0
    let llmCount = 0
    for (const report of reports) {
      try {
        const next = await deepReadSingleReport(report, settings)
        const llmApplied = Boolean(next.cause?.llm?.llmApplied)
        if (llmApplied) llmCount += 1
        await saveTopicReport(storageRepository, { ...report, reportV2: next, status: 'ready' })
        okCount += 1
      } catch (err) {
        console.error('[topic-report-v2-scheduler] 单报告深读失败（跳过）:', report?.id, err?.message || err)
      }
    }
    writeReportV2ScheduleState({ lastRunMonth: runMonth, lastRunAt: now.toISOString(), lastResult: 'ok', lastError: '' })
    logAudit({
      username: 'system-scheduler',
      action: 'topic_report_v2.monthly_deep_read',
      detail: { trigger, result: 'ok', reports: reports.length, ok: okCount, llmApplied: llmCount },
    })
    return { ok: true, reports: okCount, llmApplied: llmCount }
  } catch (err) {
    const error = String(err?.message || err)
    writeReportV2ScheduleState({ lastRunAt: now.toISOString(), lastResult: 'error', lastError: error })
    logAudit({
      username: 'system-scheduler',
      action: 'topic_report_v2.monthly_deep_read',
      detail: { trigger, result: 'error', error },
    })
    console.error('[topic-report-v2-scheduler] 深读失败:', error)
    return { ok: false, error }
  }
}

/**
 * 启动补跑判定（纯函数，可单测）：当月 1 号已过且 lastRunMonth !== 当月 → 需补跑。
 * @param {Date} now
 * @param {TopicReportV2ScheduleState | null} state
 */
export function shouldCatchUp(now, state) {
  const firstOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
  if (firstOfThisMonth.getTime() > now.getTime()) return false
  return state?.lastRunMonth !== currentYearMonth(now)
}

const SET_TIMEOUT_MAX_MS = 2 ** 31 - 1
let schedulerTimer = null

/**
 * 启动月度深读定时器（setTimeout 分段重挂，同 topicRecommendScheduler 配方）。
 * @returns {() => void} stop
 */
export function startTopicReportV2Scheduler() {
  const arm = () => {
    const delay = nextMonthlyRunAt(new Date()).getTime() - Date.now() + 1000
    if (delay > SET_TIMEOUT_MAX_MS) {
      schedulerTimer = setTimeout(arm, SET_TIMEOUT_MAX_MS)
      return
    }
    schedulerTimer = setTimeout(async () => {
      try {
        await generateTopicReportV2Batch({ trigger: 'schedule' })
      } catch (err) {
        console.error('[topic-report-v2-scheduler] 定时深读异常:', err)
      }
      arm()
    }, Math.max(delay, 60 * 1000))
  }
  const catchUp = async () => {
    if (shouldCatchUp(new Date(), readReportV2ScheduleState())) {
      console.log('[topic-report-v2-scheduler] 启动补跑：当月未深读')
      try {
        await generateTopicReportV2Batch({ trigger: 'catch-up' })
      } catch (err) {
        console.error('[topic-report-v2-scheduler] 启动补跑异常:', err)
      }
    }
  }
  void catchUp().finally(() => arm())
  return () => {
    if (schedulerTimer) clearTimeout(schedulerTimer)
    schedulerTimer = null
  }
}

/** 调度状态快照（前端呈现「上次深读于」用） */
export function readReportV2ScheduleSnapshot() {
  const state = readReportV2ScheduleState()
  return {
    lastRunMonth: state?.lastRunMonth || '',
    lastRunAt: state?.lastRunAt || '',
    lastResult: state?.lastResult || '',
    lastError: state?.lastError || '',
  }
}
