import { beforeEach, describe, expect, it, vi } from 'vitest'

/** @type {any[]} */
const loadedBatches = []

vi.mock('./period.js', () => ({
  periodFromSnapshot: vi.fn(() => ({ id: 'p1', label: '近6个月', granularity: 'custom', customFromMonth: '2026-04', customToMonth: '2026-12', startDate: '2026-04-01', endDate: '2026-12-31' })),
  loadRecordsForTopicPeriod: vi.fn(async () => loadedBatches.shift() || []),
}))

vi.mock('./v2/generateReport.js', () => ({
  generateTopicReportV2: vi.fn(async ({ records }) => ({ version: 2, recordsCount: records.length, conclusion: {}, voice: {}, cause: {}, evidencePanel: {} })),
}))

vi.mock('./store.js', () => ({
  saveTopicReport: vi.fn(async (adapter, report) => report),
  mergeTopicReports: vi.fn((list) => list[0]),
}))

// 12-06 手动触发即深读：mock 深读与可用性（runTopicReportJob 内消费）
/** @type {any} */
const deepReadMock = vi.fn(async (reportV2) => ({
  title: '人话标题·带宽不达标',
  headline: '一句话结论：带宽实测低于订购规格，需排查限速配置。',
  hypotheses: [],
}))
vi.mock('./v2/llmDeepRead.js', () => ({
  deepReadTopicWithLlm: /** @type {any} */ ((...args) => deepReadMock(...args)),
}))
/** @type {any} */
const llmAvailableMock = vi.fn(() => false)
vi.mock('../llmClient.js', () => ({
  isLlmAvailable: /** @type {any} */ ((...args) => llmAvailableMock(...args)),
}))

import { runTopicReportJob } from './generateJob.js'
import { generateTopicReportV2 } from './v2/generateReport.js'
import { filterRecordsForTopicRecommend } from './recommendScope.js'

/** @returns {any} */
function postUse(score, opts = {}) {
  return {
    id: opts.id || `pu-${score}-${Math.random().toString(36).slice(2, 7)}`,
    dataSourceType: 'post_use_rating',
    ratingScore: score,
    commentText: opts.commentText || '',
    ...opts.extra,
  }
}

/** @param {any} [opts] @returns {any} */
const complaint = (opts = {}) => ({
  id: opts.id || `cp-${Math.random().toString(36).slice(2, 7)}`,
  dataSourceType: 'complaint_ticket',
  ...opts.extra,
})

function adapterWith(records) {
  /** @type {object[]} */
  let savedReports = []
  return {
    init: async () => {},
    listRecords: async () => ({ records, total: records.length }),
    putMeta: async (key, value) => {
      savedReports = value.reports || savedReports
    },
    getMeta: async () => ({ version: 1, reports: savedReports }),
  }
}

describe('runTopicReportJob V2 化 + 用后即评口径统一（12-04 方向 A / 12-05 V2）', () => {
  beforeEach(() => {
    vi.mocked(generateTopicReportV2).mockClear()
    deepReadMock.mockClear()
    llmAvailableMock.mockReset()
    llmAvailableMock.mockReturnValue(false)
  })

  it('recommended 专题：10 分无负面被丢弃，低分与工单保留（既有行为不回退）；产物为 reportV2', async () => {
    const records = [
      postUse(10, { commentText: '很好用' }),
      postUse(3, { commentText: '退订被卡住' }),
      complaint(),
    ]
    const report = { id: 'r1', origin: 'recommended', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    loadedBatches.push(records)
    const next = await runTopicReportJob({ adapter: adapterWith(records), report })
    /** @type {any} */
    const passed = vi.mocked(generateTopicReportV2).mock.calls[0][0].records
    expect(passed).toHaveLength(2)
    expect(passed.map((r) => r.ratingScore)).toContain(3)
    expect(/** @type {any} */ (next).status).toBe('ready')
    // V2 产物落装（不再产 brief）
    expect(/** @type {any} */ (next).reportV2.version).toBe(2)
    expect(/** @type {any} */ (next).reportV2.recordsCount).toBe(2)
  })

  it('custom 专题：同样过滤——10 分无负面不再全量直灌（口径统一保持）', async () => {
    const records = [
      postUse(10, { commentText: '业务使用完毕，正常退订' }),
      postUse(8, { commentText: '退订入口找不到' }),
      complaint(),
    ]
    const report = { id: 'r2', origin: 'custom', topic: { type: 'common_issue', title: '退订与释放' }, period: {}, status: 'generating' }
    loadedBatches.push(records)
    await runTopicReportJob({ adapter: adapterWith(records), report })
    /** @type {any} */
    const passed = vi.mocked(generateTopicReportV2).mock.calls[0][0].records
    expect(passed).toHaveLength(2)
    expect(passed.find((r) => r.ratingScore === 10)).toBeUndefined()
  })

  it('过滤幂等：调用方已过筛的 records 不受二次过滤影响', async () => {
    const preFiltered = filterRecordsForTopicRecommend([
      postUse(3),
      complaint(),
    ])
    const report = { id: 'r3', origin: 'recommended', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    loadedBatches.push(preFiltered)
    await runTopicReportJob({ adapter: adapterWith([]), report, records: preFiltered })
    const passed = vi.mocked(generateTopicReportV2).mock.calls[0][0].records
    expect(passed).toHaveLength(2)
  })

  it('失败路径：生成异常 → status=failed + error 文案（V2 异常面保持）', async () => {
    const report = { id: 'r5', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    vi.mocked(generateTopicReportV2).mockRejectedValueOnce(new Error('LLM 网关超时'))
    const next = await runTopicReportJob({ adapter: adapterWith([]), report, records: [complaint()] })
    expect(/** @type {any} */ (next).status).toBe('failed')
    expect(/** @type {any} */ (next).error).toBeTruthy()
  })

  it('12-05 重设计接线：推荐卡带 recordIds → explicitRecordIds 传入报告生成（不重匹配）', async () => {
    // 推荐缓存里有带 recordIds 的 LLM 聚题卡
    const cacheAdapter = {
      ...adapterWith([]),
      getMeta: async (key) => key?.includes?.('recommend_cache')
        ? { cards: [{ id: 'llm-topic-1', recordIds: ['rec-a', 'rec-b', 'rec-c'] }] }
        : { version: 1, reports: [] },
    }
    const report = {
      id: 'r6',
      origin: 'recommended',
      sourceRecommendationId: 'llm-topic-1',
      topic: { type: 'common_issue', title: 'X' },
      period: {},
      status: 'generating',
    }
    await runTopicReportJob({ adapter: cacheAdapter, report, records: [complaint()] })
    const call = vi.mocked(generateTopicReportV2).mock.calls[0][0]
    expect(call.explicitRecordIds).toEqual(['rec-a', 'rec-b', 'rec-c'])
  })

  it('12-05 接线：无 sourceRecommendationId 或缓存无该卡 → 不传 explicitRecordIds（关键词匹配保持）', async () => {
    const report = {
      id: 'r7',
      origin: 'custom',
      topic: { type: 'common_issue', title: 'X' },
      period: {},
      status: 'generating',
    }
    await runTopicReportJob({ adapter: adapterWith([]), report, records: [complaint()] })
    const call = vi.mocked(generateTopicReportV2).mock.calls[0][0]
    expect(call.explicitRecordIds).toBeUndefined()
  })

  it('12-06 死穴修复：LLM 卡缓存 miss（卡不在/无 recordIds）→ failed 可见，不静默回退重匹配', async () => {
    // 缓存存在但找不到该 llm: 卡（缓存被重建，recordIds 溯源断裂）
    const cacheAdapter = {
      ...adapterWith([]),
      getMeta: async (key) => key?.includes?.('recommend_cache')
        ? { cards: [{ id: 'llm-other-card', recordIds: ['rec-x'] }] }
        : { version: 1, reports: [] },
    }
    const report = {
      id: 'r7b',
      origin: 'recommended',
      sourceRecommendationId: 'llm:某专题标题',
      topic: { type: 'common_issue', title: 'X' },
      period: {},
      status: 'generating',
    }
    const next = await runTopicReportJob({ adapter: cacheAdapter, report, records: [complaint()] })
    expect(/** @type {any} */ (next).status).toBe('failed')
    expect(/** @type {any} */ (next).error).toContain('重新从推荐面板纳入分析')
    // 非 llm 前缀卡缓存 miss → 保持原回退行为（报告不断供）
    const report2 = {
      id: 'r7c',
      origin: 'recommended',
      sourceRecommendationId: 'rule-card-1',
      topic: { type: 'common_issue', title: 'X' },
      period: {},
      status: 'generating',
    }
    const next2 = await runTopicReportJob({ adapter: cacheAdapter, report: report2, records: [complaint()] })
    expect(/** @type {any} */ (next2).status).toBe('ready')
  })

  it('12-06 手动触发即深读：LLM 可用 → 深读落装标题/结论句/cause.llm（对齐调度器先例形态）', async () => {
    llmAvailableMock.mockReturnValueOnce(true)
    const report = { id: 'r8', origin: 'custom', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    const next = await runTopicReportJob({ adapter: adapterWith([]), report, records: [complaint()], settings: { llmServerConfigured: true } })
    expect(deepReadMock).toHaveBeenCalledTimes(1)
    /** @type {any} */
    const v2 = next.reportV2
    expect(v2.cause.llm).toBeTruthy()
    expect(v2.cause.llm.title).toBe('人话标题·带宽不达标')
    expect(v2.conclusion.titlePolishedByLlm).toBe(true)
    expect(v2.conclusion.title).toBe('人话标题·带宽不达标')
    expect(v2.conclusion.headline).toContain('一句话结论')
    expect(next.status).toBe('ready')
  })

  it('12-06 深读降级：LLM 未配置 → 不调深读，规则层 V2 照常返回（零回归）', async () => {
    const report = { id: 'r9', origin: 'custom', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    const next = await runTopicReportJob({ adapter: adapterWith([]), report, records: [complaint()], settings: { llmServerConfigured: false } })
    expect(deepReadMock).not.toHaveBeenCalled()
    expect(/** @type {any} */ (next).status).toBe('ready')
    expect(/** @type {any} */ (next).reportV2.conclusion.titlePolishedByLlm).toBeUndefined()
  })

  it('12-06 深读失败不阻断：深读 throw → 报告仍 ready 落库（规则层形态）', async () => {
    llmAvailableMock.mockReturnValueOnce(true)
    deepReadMock.mockRejectedValueOnce(new Error('LLM 输出被截断'))
    const report = { id: 'r10', origin: 'custom', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    const next = await runTopicReportJob({ adapter: adapterWith([]), report, records: [complaint()], settings: { llmServerConfigured: true } })
    expect(/** @type {any} */ (next).status).toBe('ready')
    expect(/** @type {any} */ (next).reportV2.conclusion.titlePolishedByLlm).toBeUndefined()
  })
})
