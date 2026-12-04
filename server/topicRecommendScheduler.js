import { logAudit } from './audit.js'
import { storageRepository } from './storageRepository.js'
import { isLlmConfigured, resolveLlmApiKey, resolveLlmBaseUrl, resolveLlmModel } from './llmConfig.js'
import { createLlmTransport } from './enrichRunner.js'
import { setLlmTransport, resolveSettingsForLlm } from '../src/lib/llmClient.js'
import {
  buildRecommendCacheKey,
  saveRecommendCache,
} from '../src/lib/topicAnalysis/recommendCache.js'
import { recommendTopics, topRecommendCards } from '../src/lib/topicAnalysis/recommendTopics.js'
import { polishRecommendationsWithLlm } from '../src/lib/topicAnalysis/llmRecommend.js'
import { buildRollingMonthPeriod, currentYearMonth } from '../src/lib/topicAnalysis/period.js'

/**
 * 专题推荐月度服务端生成（12-04 拍板：前端现算太慢，改服务端每月 1 号 0 点自动生成，
 * 前端只读缓存呈现）。骨架对齐 patrolReportScheduler 先例：进程内 setTimeout 自愈 +
 * 状态 meta 幂等 + 启动 catch-up 补跑 + 审计落库。
 *
 * 触发口径（用户 12-04 拍板）：
 * - 每月 1 号 00:00（自然月窗口完整，与月度分析心智对齐）；
 * - 启动自愈：服务重启时若当月 1 号已过且 lastRunMonth !== 当月 → 立即补跑
 *   （含上线首日：部署完成当天就有干净缓存，不必等下月 1 号）；
 * - 失败记 state 等待下次触发/手动兜底，不抛出。
 */

export const META_KEY_TOPIC_RECOMMEND_SCHED_STATE = 'topic_recommend_schedule_state_v1'

/** @typedef {{ lastRunMonth: string, lastRunAt: string, lastResult: string, lastError?: string }} TopicRecommendScheduleState */

/**
 * 下一次「每月 1 号 0 点」时刻。
 * @param {Date} now
 */
export function nextMonthlyRunAt(now) {
  const firstOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
  if (firstOfThisMonth.getTime() > now.getTime()) return firstOfThisMonth
  return new Date(now.getFullYear(), now.getMonth() + 1, 1, 0, 0, 0, 0)
}

/**
 * @returns {TopicRecommendScheduleState | null}
 */
export function readRecommendScheduleState() {
  try {
    const raw = storageRepository.getMeta(META_KEY_TOPIC_RECOMMEND_SCHED_STATE)
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

function writeRecommendScheduleState(patch) {
  try {
    const prev = readRecommendScheduleState() || {}
    storageRepository.putMeta(META_KEY_TOPIC_RECOMMEND_SCHED_STATE, {
      lastRunMonth: patch.lastRunMonth ?? prev.lastRunMonth ?? '',
      lastRunAt: patch.lastRunAt ?? prev.lastRunAt ?? '',
      lastResult: patch.lastResult ?? prev.lastResult ?? '',
      lastError: patch.lastError ?? '',
      ...patch,
    })
  } catch (err) {
    console.error('[topic-recommend-scheduler] state 写入失败:', err)
  }
}

/**
 * 生成一次推荐缓存（核心链路）：近 9 月窗口加载 → 规则推荐（含用后即评满分过滤，
 * 12-04 口径统一后的判据）→ LLM polish（服务端配置了 LLM 时）→ 覆盖写共享缓存。
 * 前端零改动即可读到（同一 meta 键）。
 * @param {{ trigger?: 'schedule' | 'catch-up' | 'manual' }} [options]
 * @returns {Promise<{ ok: boolean, cards?: number, error?: string }>}
 */
export async function generateTopicRecommendations(options = {}) {
  const trigger = options.trigger || 'manual'
  const now = new Date()
  const runMonth = currentYearMonth(now)
  const toMonth = runMonth
  try {
    const period = buildRollingMonthPeriod(9, now)
    // 服务端走同步 storageRepository 协议：listRecords 分页协议与前端 adapter 等价（listAllFeedbacks 同源）
    const { listAllFeedbacks } = await import('../src/storage/feedbackStore.js')
    const fromMonth = period?.customFromMonth || ''
    const toMonthWindow = period?.customToMonth || ''
    const all = await listAllFeedbacks(storageRepository, {
      fields: 'list',
      ...(fromMonth && toMonthWindow ? { importMonthFrom: fromMonth, importMonthTo: toMonthWindow } : {}),
    })
    // 规则推荐先行固化（12-04 探针实证）：resolveSettingsForLlm 在 LLM 未配置时 throw，
    // 不能放在主链——月度调度是无人值守后台链路，规则卡是底线产物，LLM polish 降级为可选增强。
    const candidates = recommendTopics({
      records: all,
      actionItems: [],
      periodLabel: period.label,
      toMonth,
    })
    let polished = topRecommendCards(candidates)
    let didLlm = false
    if (candidates.length && isLlmConfigured()) {
      try {
        const settings = await resolveSettingsForLlm({
          llmApiKey: resolveLlmApiKey(),
          llmBaseUrl: resolveLlmBaseUrl(),
          llmModel: resolveLlmModel(),
          llmServerConfigured: isLlmConfigured(),
        })
        setLlmTransport(createLlmTransport(), { llmServerConfigured: true })
        const next = await polishRecommendationsWithLlm(candidates, settings)
        if (Array.isArray(next) && next.length) {
          polished = topRecommendCards(next)
          didLlm = true
        }
      } catch (err) {
        console.error('[topic-recommend-scheduler] LLM polish 失败，保留规则卡:', err?.message || err)
      }
    }
    await saveRecommendCache(storageRepository, {
      key: buildRecommendCacheKey({ toMonth }),
      toMonth,
      recordsRevision: 0,
      llmPolished: didLlm,
      cards: polished,
    })
    writeRecommendScheduleState({
      lastRunMonth: runMonth,
      lastRunAt: now.toISOString(),
      lastResult: 'ok',
      lastError: '',
    })
    logAudit({
      username: 'system-scheduler',
      action: 'topic_recommend.monthly_generate',
      detail: { trigger, result: 'ok', records: all.length, cards: polished.length, llmPolished: didLlm },
    })
    return { ok: true, cards: polished.length }
  } catch (err) {
    const error = String(err?.message || err)
    writeRecommendScheduleState({
      lastRunAt: now.toISOString(),
      lastResult: 'error',
      lastError: error,
    })
    logAudit({
      username: 'system-scheduler',
      action: 'topic_recommend.monthly_generate',
      detail: { trigger, result: 'error', error },
    })
    console.error('[topic-recommend-scheduler] 生成失败:', error)
    return { ok: false, error }
  }
}

/**
 * 启动补跑判定（纯函数，可单测）：当月 1 号已过且 lastRunMonth !== 当月 → 需补跑。
 * 含上线首日场景：部署当天 state 为空 → 必补跑（12-04 拍板「上线首次启动立即补跑」）。
 * @param {Date} now
 * @param {TopicRecommendScheduleState | null} state
 */
export function shouldCatchUp(now, state) {
  const firstOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
  if (firstOfThisMonth.getTime() > now.getTime()) return false
  return state?.lastRunMonth !== currentYearMonth(now)
}

let schedulerTimer = null

/**
 * setTimeout 32 位上限（2^31-1 ms ≈ 24.85 天）：超限时 Node 不报错而是
 * 静默钳成 1ms 立即触发（TimeoutOverflowWarning），月度延迟在月初 5 天内
 * 启动必然超限 → 生成无限重跑、事件循环被同步计算反复占死（12-05 生产事故）。
 * 修法：超限时间隔重挂——中间醒来只重设闹钟不执行生成，语义仍是精确到秒的
 * 「每月 1 号 0 点」，与直接挂长延迟完全等价。
 */
const SET_TIMEOUT_MAX_MS = 2 ** 31 - 1

/**
 * 启动月度定时器（对齐 patrolReportScheduler 自愈模式）。
 * - 启动 catch-up：当月 1 号已过且 lastRunMonth !== 当月 → 立即补跑（幂等）
 * - 定时 arm：距下次 1 号 0 点的毫秒差（+1s 缓冲）；超过 setTimeout 上限走分段重挂
 * @returns {() => void} stop
 */
export function startTopicRecommendScheduler() {
  const arm = () => {
    const delay = nextMonthlyRunAt(new Date()).getTime() - Date.now() + 1000
    if (delay > SET_TIMEOUT_MAX_MS) {
      // 分段闹钟：醒来只重挂，不执行生成（生产 12-05 实证：钳 1ms = 无限循环）
      schedulerTimer = setTimeout(arm, SET_TIMEOUT_MAX_MS)
      return
    }
    schedulerTimer = setTimeout(async () => {
      try {
        await generateTopicRecommendations({ trigger: 'schedule' })
      } catch (err) {
        console.error('[topic-recommend-scheduler] 定时生成异常:', err)
      }
      arm()
    }, Math.max(delay, 60 * 1000))
  }
  const catchUp = async () => {
    if (shouldCatchUp(new Date(), readRecommendScheduleState())) {
      console.log('[topic-recommend-scheduler] 启动补跑：当月未生成')
      try {
        await generateTopicRecommendations({ trigger: 'catch-up' })
      } catch (err) {
        console.error('[topic-recommend-scheduler] 启动补跑异常:', err)
      }
    }
  }
  void catchUp().finally(() => arm())
  return () => {
    if (schedulerTimer) clearTimeout(schedulerTimer)
    schedulerTimer = null
  }
}

/** 调度状态快照（前端呈现「上次生成于」用） */
export function readRecommendScheduleSnapshot() {
  const state = readRecommendScheduleState()
  return {
    lastRunMonth: state?.lastRunMonth || '',
    lastRunAt: state?.lastRunAt || '',
    lastResult: state?.lastResult || '',
    lastError: state?.lastError || '',
  }
}
