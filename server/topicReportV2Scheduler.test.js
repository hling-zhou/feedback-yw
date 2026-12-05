import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * V2 专题报告月度深读调度器守卫（12-05 拍板：③章深读调度式生成）。
 * 覆盖：nextMonthlyRunAt 日期数学、shouldCatchUp 补跑判定三态、
 * generateTopicReportV2Batch 全链路（种子报告 → reportV2 落库 round-trip +
 * LLM 未配置时如实 cause.llm=null + state/审计）。
 * 模式对齐 topicRecommendScheduler.test.js：env 先行 + 动态 import + describe.skipIf。
 */
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-topic-report-v2-sch-'))
process.env.AUTH_DATABASE_PATH = path.join(TMP_DIR, 't.db')
process.env.SERVER_DATA_DIR = TMP_DIR
process.env.JWT_SECRET = 'test-jwt-secret-for-topic-report-v2-sch'

const sqliteMod = await import('./db.js').catch(() => null)
const sqliteAvailable = Boolean(sqliteMod?.getDb)
const { getDb, closeDb } = sqliteAvailable
  ? /** @type {typeof import('./db.js')} */ (sqliteMod)
  : /** @type {any} */ ({})

describe.skipIf(!sqliteAvailable)('topicReportV2Scheduler 月度深读守卫', () => {
  /** @type {any} */ let db = null
  /** @type {any} */ let mod = null
  /** @type {any} */ let storageRepo = null

  beforeAll(async () => {
    getDb()
    const { initBusinessSchema } = await import('./businessDb.js')
    initBusinessSchema()
    db = getDb()
    mod = await import('./topicReportV2Scheduler.js')
    const { storageRepository } = await import('./storageRepository.js')
    storageRepo = storageRepository
  })

  afterAll(() => {
    closeDb()
  })

  beforeEach(() => {
    db.prepare('DELETE FROM records').run()
    db.prepare('DELETE FROM meta').run()
    db.prepare('DELETE FROM audit_log').run()
  })

  it('① nextMonthlyRunAt：月内 → 次月 1 号 0 点', () => {
    const next = mod.nextMonthlyRunAt(new Date(2026, 11, 15, 10, 0, 0, 0))
    expect([next.getFullYear(), next.getMonth(), next.getDate()]).toEqual([2027, 0, 1])
  })

  it('② shouldCatchUp 三态：当月已跑不补 / 上月跑过必补 / state 空必补（上线首日）', () => {
    const now = new Date(2026, 11, 15, 10, 0, 0, 0)
    expect(mod.shouldCatchUp(now, { lastRunMonth: '2026-12', lastRunAt: '', lastResult: 'ok' })).toBe(false)
    expect(mod.shouldCatchUp(now, { lastRunMonth: '2026-11', lastRunAt: '', lastResult: 'ok' })).toBe(true)
    expect(mod.shouldCatchUp(now, null)).toBe(true)
    // 月 1 号恰 0 点 → 算「已过」（getTime() > 严格大于），lastRunMonth=上月 ≠ 当月 → 补跑
    expect(mod.shouldCatchUp(new Date(2026, 11, 1, 0, 0, 0, 0), { lastRunMonth: '2026-11', lastRunAt: '', lastResult: 'ok' })).toBe(true)
    // 1 号之前的分秒（11 月 30 日 23:59）→ 未到 → 不补
    expect(mod.shouldCatchUp(new Date(2026, 10, 30, 23, 59, 59, 0), { lastRunMonth: '2026-11', lastRunAt: '', lastResult: 'ok' })).toBe(false)
  })

  it('③ generateTopicReportV2Batch：种子报告 → reportV2 落库 round-trip（LLM 未配置如实 null）', async () => {
    const { loadTopicReports, saveTopicReport } = await import('../src/lib/topicAnalysis/store.js')
    // 种子：一条专题报告 + 两条匹配记录
    await saveTopicReport(storageRepo, {
      id: 'rpt-seed-1',
      title: '弹性公网IP · 带宽限速',
      type: 'product_issue',
      topic: { type: 'product_issue', product: '弹性公网IP', problemKey: '带宽限速' },
      period: { customFromMonth: '2026-07', customToMonth: '2026-12', label: '近6个月' },
      status: 'ready',
      brief: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    // 种子记录：records 表 (id,payload) 结构，业务字段走 putRecord（同推荐调度器测试先例）
    storageRepo.putRecord({
      id: 'rec-1',
      recordType: 'complaint_ticket',
      importMonth: '2026-08',
      product: '弹性公网IP',
      problemType: '带宽限速',
      painPoint: '申请 500M 带宽被限速，业务受影响',
      requestScene: '带宽调整',
      journeyL1: '使用中',
      sentiment: 'negative',
      ratingScore: 1,
      customerRequest: '希望解除限速',
      customerName: '测试客户',
    })

    const result = await mod.generateTopicReportV2Batch({ trigger: 'manual' })
    expect(result.ok).toBe(true)
    expect(result.reports).toBe(1)

    // round-trip：reportV2 落库且结构齐
    const reports = await loadTopicReports(storageRepo)
    const saved = reports.find((item) => item.id === 'rpt-seed-1')
    expect(saved?.reportV2?.version).toBe(2)
    expect(saved.reportV2.conclusion.metrics.sampleSize).toBeGreaterThanOrEqual(1)
    expect(saved.reportV2.cause).toBeTruthy()
    // LLM 未配置（测试环境）→ 如实 null，不造假
    expect(saved.reportV2.cause.llm).toBe(null)
    expect(saved.reportV2.conclusion.titlePolishedByLlm).toBe(false)
    expect(saved.reportV2.conclusion.headline).toBe('')

    // state + 审计
    const state = mod.readReportV2ScheduleState()
    expect(state.lastResult).toBe('ok')
    const auditRow = db.prepare('SELECT * FROM audit_log WHERE action = ?').get('topic_report_v2.monthly_deep_read')
    expect(auditRow).toBeTruthy()
  })

  it('④ 零报告 → ok=true reports=0（幂等空转）', async () => {
    const result = await mod.generateTopicReportV2Batch({ trigger: 'manual' })
    expect(result.ok).toBe(true)
    expect(result.reports).toBe(0)
  })

  it('⑤ 状态快照：空 state → 各字段空串', () => {
    const snap = mod.readReportV2ScheduleSnapshot()
    expect(snap.lastRunMonth).toBe('')
    expect(snap.lastResult).toBe('')
  })
})
