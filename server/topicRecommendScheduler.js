import { logAudit } from './audit.js'
import { storageRepository } from './storageRepository.js'
import { isLlmConfigured, resolveLlmApiKey, resolveLlmBaseUrl, resolveLlmModel } from './llmConfig.js'
import { createLlmTransport } from './enrichRunner.js'
import { setLlmTransport, resolveSettingsForLlm } from '../src/lib/llmClient.js'
import {
  buildRecommendCacheKey,
  saveRecommendCache,
} from '../src/lib/topicAnalysis/recommendCache.js'
import { recommendTopics, topRecommendCards, buildClusterRepresentatives, buildLlmTopicCard, assembleRecommendCards } from '../src/lib/topicAnalysis/recommendTopics.js'
import { clusterTopicsWithLlm, getClusterRawTopics } from '../src/lib/topicAnalysis/llmTopicCluster.js'
import { splitTopicRecommendWindow } from '../src/lib/topicAnalysis/period.js'
import { buildRollingMonthPeriod, currentYearMonth, TOPIC_ROLLING_MONTHS } from '../src/lib/topicAnalysis/period.js'
import { loadManagedProductCatalog } from '../src/storage/productCatalogStore.js'
import { getCatalogProducts } from '../src/lib/productCatalogLoader.js'
import { scopeTopicAnalysisRecords } from '../src/lib/productCatalog/analysisScope.js'
import { buildTracedCustomerIndex, tracedRowsFromJiraItems, tracedRowsFromVisits } from '../src/lib/topicAnalysis/tracedCustomers.js'
import { loadVisitRecords } from '../src/lib/postUseRating/visitRecords.js'
import { filterRecordsForTopicRecommend } from '../src/lib/topicAnalysis/recommendScope.js'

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
 * 生成一次推荐缓存（核心链路）：近 9 月窗口加载 → 目录过滤（12-06 ③）→ 溯源索引
 * 构建（12-06 ①-A）→ 规则推荐（用后即评渠道排噪 + 满分过滤，12-04/12-06 口径）→
 * LLM polish（服务端配置了 LLM 时）→ 覆盖写共享缓存。
 * 前端零改动即可读到（同一 meta 键）。
 * @param {{ trigger?: 'schedule' | 'catch-up' | 'manual' }} [options]
 * @returns {Promise<{ ok: boolean, cards?: number, error?: string }>}
 */

/**
 * 服务端构建「已溯源客户」索引（12-06 拍板①-A 数据源读取，只在本文件消费）：
 * - 省代表回访：meta post_use_visit_records_v1（loadVisitRecords 单源 normalize）；
 * - 产品部溯源：post_use_jira_items 全量（仓储 list limit:0 = 不分页）。
 * 索引构建单源 tracedCustomers.buildTracedCustomerIndex（键空间与推荐侧同判据）。
 * 任一数据源读取失败不阻断生成——该源贡献的键缺失会如实收缩样本（口径一致性优先，
 * 与 keepRecordForTopicRecommend「未建索引即剔除」同一防线）。
 * @returns {Promise<import('../src/lib/topicAnalysis/tracedCustomers.js').TracedCustomerIndex>}
 */
async function buildRecommendTracedCustomerIndex() {
  const rows = []
  try {
    const visits = await loadVisitRecords({
      getMeta: (key) => Promise.resolve(storageRepository.getMeta(key)),
      putMeta: () => Promise.resolve(),
    })
    rows.push(...tracedRowsFromVisits(visits))
  } catch (err) {
    console.error('[topic-recommend-scheduler] 回访记录读取失败（该源不入索引）:', err?.message || err)
  }
  try {
    const { postUseJiraRepository } = await import('./postUseJiraRepository.js')
    const { items } = postUseJiraRepository.list({ limit: 0 })
    rows.push(...tracedRowsFromJiraItems(items))
  } catch (err) {
    console.error('[topic-recommend-scheduler] 溯源清单读取失败（该源不入索引）:', err?.message || err)
  }
  return buildTracedCustomerIndex(rows)
}

export async function generateTopicRecommendations(options = {}) {
  const trigger = options.trigger || 'manual'
  const now = new Date()
  const runMonth = currentYearMonth(now)
  const toMonth = runMonth
  try {
    const period = buildRollingMonthPeriod(TOPIC_ROLLING_MONTHS, now)
    // 服务端走同步 storageRepository 协议：listRecords 分页协议与前端 adapter 等价（listAllFeedbacks 同源）
    const { listAllFeedbacks } = await import('../src/storage/feedbackStore.js')
    const fromMonth = period?.customFromMonth || ''
    const toMonthWindow = period?.customToMonth || ''
    const all = await listAllFeedbacks(storageRepository, {
      fields: 'list',
      ...(fromMonth && toMonthWindow ? { importMonthFrom: fromMonth, importMonthTo: toMonthWindow } : {}),
    })
    // 产品范围 = 平台配置产品单源（12-06 拍板③）：只留目录开启分析的产品并 canonicalize，
    // 与报告链 loadRecordsForTopicPeriod 同判据（period.js 先例）。
    // 先 loadManagedProductCatalog 刷新进程内缓存（10-25 陈旧缓存坑，reminders/MCP 先例）。
    await loadManagedProductCatalog(storageRepository)
    const scoped = scopeTopicAnalysisRecords(all, getCatalogProducts())
    // ①-A 已溯源客户索引（12-06 拍板①）：省代表回访 meta + 产品部溯源 jira 表。
    // 用后即评仅 callback 渠道或命中此索引的记录进推荐（判据单源 keepRecordForTopicRecommend）。
    const tracedIndex = await buildRecommendTracedCustomerIndex()
    // 判据单源：调度器与 recommendTopics 内部用同一 filterRecordsForTopicRecommend，
    // 此处先跑一遍只为审计统计（recommendedConsumed = 实际进推荐管线的样本数，
    // 与 records=目录过滤后条数分列呈现——两层口径差值可观测）
    const recommendConsumed = filterRecordsForTopicRecommend(scoped, tracedIndex).length
    // 规则推荐先行固化（12-04 探针实证）：resolveSettingsForLlm 在 LLM 未配置时 throw，
    // 不能放在主链——月度调度是无人值守后台链路，规则卡是底线产物，LLM polish 降级为可选增强。
    const candidates = recommendTopics({
      records: scoped,
      tracedIndex,
      actionItems: [],
      periodLabel: period.label,
      toMonth,
    })
    let polished = topRecommendCards(candidates)
    let didLlm = false
    // 12-05 重设计 Phase 2：LLM 语义聚题——专题定义权移交（数字禁区/id 白名单/规则复算三件套）
    let llmTopicCount = 0
    let representativeCount = 0
    // 12-06 C 方案落装审计：LLM raw 题数 vs 落装题数——「想出 N 题被截断」与「只出了 N 题」从此可区分
    let clusterRawTopicCount = 0
    let clusterTruncated = false
    if (candidates.length && isLlmConfigured()) {
      try {
        // 顺序铁律（12-05 时序缺口修复）：setLlmTransport 必须先于 resolveSettingsForLlm——
        // 注入晚于解析会走 apiFetch → Node 进程无 localStorage → 静默 false → 深读静默跳过。
        setLlmTransport(createLlmTransport(), { llmServerConfigured: true })
        const settings = await resolveSettingsForLlm({
          llmApiKey: resolveLlmApiKey(),
          llmBaseUrl: resolveLlmBaseUrl(),
          llmModel: resolveLlmModel(),
          llmServerConfigured: isLlmConfigured(),
        })
        // Phase 1 召回池 + Phase 2 聚题
        const representatives = buildClusterRepresentatives(candidates, scoped)
        representativeCount = representatives.length
        if (representatives.length >= 3) {
          // raw 题数与落装产物一并取（llmTopicCluster 内部一次调用双产物透出）
          const { topics, rawData } = await clusterTopicsWithLlm(representatives, settings)
          clusterRawTopicCount = getClusterRawTopics(rawData)
          if (Array.isArray(topics) && topics.length) {
            clusterTruncated = clusterRawTopicCount > topics.length
            const window = splitTopicRecommendWindow(toMonth)
            const llmCards = topics
              .map((topic) => buildLlmTopicCard(topic, scoped, window, period.label, []))
              .filter(Boolean)
            if (llmCards.length) {
              llmTopicCount = llmCards.length
              // Phase 3 组装：LLM 卡在前 + 规则卡重叠 ≥50% 过滤补位
              polished = assembleRecommendCards(llmCards, candidates)
              didLlm = true
            }
          }
        }
      } catch (err) {
        console.error('[topic-recommend-scheduler] LLM 聚题失败，保留规则卡:', err?.message || err)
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
      detail: {
        trigger,
        result: 'ok',
        records: scoped.length,
        recommendConsumed,
        cards: polished.length,
        llmPolished: didLlm,
        // 12-05 重设计审计：LLM 语义聚题产出规模（llmTopics=0 表示降级规则卡）
        llmTopics: llmTopicCount,
        representativeCount,
        // 12-06 C 方案截断审计：raw 题数 vs 落装题数——truncated=true 即「LLM 想出
        // 更多题被 25 上限截断」，与「LLM 只出了 N 题」从此可区分
        clusterRawTopicCount,
        clusterTruncated,
        tracedCodeKeys: tracedIndex.codeKeys.size,
        tracedNameProductKeys: tracedIndex.nameProductKeys.size,
      },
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
