import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

/**
 * 专题推荐月度调度器守卫（12-04 拍板：推荐改服务端每月 1 号 0 点自动生成）。
 * 覆盖：nextMonthlyRunAt 日期数学四态、generateTopicRecommendations 全链路
 * （种子记录 → 缓存落库 → state/审计）、shouldCatchUp 启动补跑判定
 * （当月已跑不重复 / 上月跑过当月未跑必补跑 / state 空必补跑=上线首日）。
 * 模式对齐 patrolReportScheduler.test.js：env 先行 + 动态 import + describe.skipIf。
 */
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-topic-recommend-sch-'))
process.env.AUTH_DATABASE_PATH = path.join(TMP_DIR, 't.db')
process.env.SERVER_DATA_DIR = TMP_DIR
process.env.JWT_SECRET = 'test-jwt-secret-for-topic-recommend-sch'

const sqliteMod = await import('./db.js').catch(() => null)
const sqliteAvailable = Boolean(sqliteMod?.getDb)
const { getDb, closeDb } = sqliteAvailable
  ? /** @type {typeof import('./db.js')} */ (sqliteMod)
  : /** @type {any} */ ({})

describe.skipIf(!sqliteAvailable)('topicRecommendScheduler 月度调度守卫', () => {
  /** @type {any} */ let db = null
  /** @type {any} */ let mod = null
  /** @type {any} */ let storageRepo = null

  beforeAll(async () => {
    getDb()
    const { initBusinessSchema } = await import('./businessDb.js')
    initBusinessSchema()
    db = getDb()
    mod = await import('./topicRecommendScheduler.js')
    const { storageRepository } = await import('./storageRepository.js')
    storageRepo = storageRepository
  })

  afterAll(() => {
    closeDb()
  })

  beforeEach(() => {
    db.prepare('DELETE FROM records').run()
    db.prepare('DELETE FROM meta').run()
  })

  it('① nextMonthlyRunAt 四态：月内/月首恰 0 点/月末/跨月', () => {
    // 12-15 → 次年 1 月 1 日
    let next = mod.nextMonthlyRunAt(new Date(2026, 11, 15, 10, 0, 0, 0))
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2027, 0, 1])
    // 12-01 00:00:00 恰到当月 1 号 → 当月已过，下次为下月
    next = mod.nextMonthlyRunAt(new Date(2026, 11, 1, 0, 0, 0, 0))
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2027, 0, 1])
    // 11-20 → 12-01
    next = mod.nextMonthlyRunAt(new Date(2026, 10, 20, 8, 30, 0, 0))
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2026, 11, 1])
    // 01-31 → 02-01（同年）
    next = mod.nextMonthlyRunAt(new Date(2026, 0, 31, 23, 59, 59, 0))
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2026, 1, 1])
  })

  it('② 全链路：种子记录 → 缓存落库 → state/审计；LLM 未配置时规则卡仍落库（12-04 探针实证回归）', async () => {
    // 种子 1 条投诉工单（让推荐管线有东西可推）——records 表是 (id,payload) 结构，
    // 业务字段走 putRecord（payload JSON + 索引列），不能直插 source 列（列不存在）
    storageRepo.putRecord({
      id: 'r-1',
      recordType: 'complaint_ticket',
      importMonth: '2026-12',
      rawText: 'EIP 退订后配额未释放，客户标签：大客户 请求节点：资源释放 工单标题：退订后资源未释放投诉',
      customerName: '测试客户',
    })
    const r = await mod.generateTopicRecommendations({ trigger: 'manual' })
    // 测试环境无 LLM 配置 → isLlmConfigured false → 规则卡链路必须 ok（resolveSettingsForLlm 不在主链）
    expect(r.ok).toBe(true)
    expect(typeof r.cards).toBe('number')
    // state 落库
    const state = mod.readRecommendScheduleSnapshot()
    expect(state.lastResult).toBe('ok')
    expect(state.lastRunMonth).toMatch(/^\d{4}-\d{2}$/)
    expect(state.lastRunAt).toBeTruthy()
    // 审计
    const audit = db.prepare("SELECT detail_json d FROM audit_log WHERE action='topic_recommend.monthly_generate' ORDER BY id DESC LIMIT 1").get()
    const detail = JSON.parse(String(audit?.d || '{}'))
    expect(detail.result).toBe('ok')
    expect(detail.trigger).toBe('manual')
    // 缓存落库（同 meta 键前端可直接读）——meta 主键 = META_KEY_TOPIC_ANALYSIS_RECOMMEND_CACHE，
    // 语义 key（'3:2026-12' 形态）存在值对象 .key 字段（recommendCacheMatches 判据）
    const { loadRecommendCache } = await import('../src/lib/topicAnalysis/recommendCache.js')
    const { currentYearMonth } = await import('../src/lib/topicAnalysis/period.js')
    const cached = await loadRecommendCache(storageRepo)
    expect(cached).toBeTruthy()
    expect(Array.isArray(cached?.cards)).toBe(true)
    expect(cached.key).toBe(`3:${currentYearMonth(new Date())}`)
  })

  it('③ shouldCatchUp：当月已跑 false / 上月跑过当月未跑 true / state 空 true / 月初 1 号前 false', () => {
    const now = new Date(2026, 11, 4, 22, 0, 0, 0) // 12-04 当月 1 号已过
    // 当月已跑 → 不补跑
    expect(mod.shouldCatchUp(now, { lastRunMonth: '2026-12', lastRunAt: 't', lastResult: 'ok' })).toBe(false)
    // 上月跑过、当月未跑 → 补跑
    expect(mod.shouldCatchUp(now, { lastRunMonth: '2026-11', lastRunAt: 't', lastResult: 'ok' })).toBe(true)
    // state 空（上线首日）→ 补跑
    expect(mod.shouldCatchUp(now, null)).toBe(true)
    // 当月 1 号前（现实不存在的态：now 落在 1 号 0 点前的同一毫秒窗）——守卫数学
    // -1ms 回退到上月末 23:59:59.999 → currentYearMonth=上月 → lastRunMonth=上月匹配 → false
    expect(mod.shouldCatchUp(new Date(2026, 11, 1, 0, 0, 0, -1), { lastRunMonth: '2026-11', lastRunAt: 't', lastResult: 'ok' })).toBe(false)
  })
})
