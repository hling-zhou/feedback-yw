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
import { buildTracedCustomerIndex } from './tracedCustomers.js'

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
      postUse(10, { commentText: '很好用', extra: { channel: 'callback' } }),
      postUse(3, { commentText: '退订被卡住', extra: { channel: 'callback' } }),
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
      postUse(10, { commentText: '业务使用完毕，正常退订', extra: { channel: 'callback' } }),
      postUse(8, { commentText: '退订入口找不到', extra: { channel: 'callback' } }),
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
      postUse(3, { extra: { channel: 'callback' } }),
      complaint(),
    ], buildTracedCustomerIndex([]))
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

  it('12-07 快照回退：LLM 卡缓存 miss 但报告自带 sourceRecordIds 快照 → 用快照继续生成（失效报错消失）', async () => {
    // 缓存被重聚覆盖（卡不在），但报告落库时快照了指派集 → 重算用自带快照
    const cacheAdapter = {
      ...adapterWith([]),
      getMeta: async (key) => key?.includes?.('recommend_cache')
        ? { cards: [{ id: 'llm-other-card', recordIds: ['rec-x'] }] }
        : { version: 1, reports: [] },
    }
    const report = {
      id: 'r-snap-1',
      origin: 'recommended',
      sourceRecommendationId: 'llm:旧专题题名',
      sourceRecordIds: ['rec-a', 'rec-b'],
      topic: { type: 'common_issue', title: 'X' },
      period: {},
      status: 'generating',
    }
    const next = await runTopicReportJob({ adapter: cacheAdapter, report, records: [complaint()] })
    expect(/** @type {any} */ (next).status).toBe('ready')
    const call = vi.mocked(generateTopicReportV2).mock.calls.at(-1)?.[0]
    expect(call.explicitRecordIds).toEqual(['rec-a', 'rec-b'])
  })

  it('12-07 快照写入：缓存找卡成功 → recordIds 快照落进报告对象（随落库持久化）', async () => {
    const cacheAdapter = {
      ...adapterWith([]),
      getMeta: async (key) => key?.includes?.('recommend_cache')
        ? { cards: [{ id: 'llm-topic-1', recordIds: ['rec-a', 'rec-b', 'rec-c'] }] }
        : { version: 1, reports: [] },
    }
    const report = {
      id: 'r-snap-2',
      origin: 'recommended',
      sourceRecommendationId: 'llm-topic-1',
      topic: { type: 'common_issue', title: 'X' },
      period: {},
      status: 'generating',
    }
    const next = await runTopicReportJob({ adapter: cacheAdapter, report, records: [complaint()] })
    expect(/** @type {any} */ (next).status).toBe('ready')
    expect(/** @type {any} */ (next).sourceRecordIds).toEqual(['rec-a', 'rec-b', 'rec-c'])
  })

  it('12-07 快照优先序：缓存卡在 → 用缓存卡（最新聚题），快照同步刷新；快照存在但缓存 miss → 快照兜底', async () => {
    const cacheAdapter = {
      ...adapterWith([]),
      getMeta: async (key) => key?.includes?.('recommend_cache')
        ? { cards: [{ id: 'llm-topic-1', recordIds: ['rec-new'] }] }
        : { version: 1, reports: [] },
    }
    const report = {
      id: 'r-snap-3',
      origin: 'recommended',
      sourceRecommendationId: 'llm-topic-1',
      sourceRecordIds: ['rec-old'],
      topic: { type: 'common_issue', title: 'X' },
      period: {},
      status: 'generating',
    }
    const next = await runTopicReportJob({ adapter: cacheAdapter, report, records: [complaint()] })
    // 缓存卡在 → 指派集用缓存卡最新值，快照同步刷新为同值
    const call = vi.mocked(generateTopicReportV2).mock.calls.at(-1)?.[0]
    expect(call.explicitRecordIds).toEqual(['rec-new'])
    expect(/** @type {any} */ (next).sourceRecordIds).toEqual(['rec-new'])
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

  it('12-07 ④章：深读产 openRecommendations → 随 cause.llm 整对象持久化（消费链自动接通）', async () => {
    llmAvailableMock.mockReturnValueOnce(true)
    deepReadMock.mockResolvedValueOnce({
      title: '人话标题·带宽不达标',
      headline: '一句话结论',
      hypotheses: [],
      openRecommendations: [
        { text: '对配额类工单增加审批进度自动通知', evidenceIds: ['q1'], isAiSuggested: true },
      ],
    })
    const report = { id: 'r-ai-rec', origin: 'custom', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    const next = await runTopicReportJob({ adapter: adapterWith([]), report, records: [complaint()], settings: { llmServerConfigured: true } })
    /** @type {any} */
    const v2 = next.reportV2
    expect(Array.isArray(v2.cause.llm.openRecommendations)).toBe(true)
    expect(v2.cause.llm.openRecommendations[0].text).toContain('审批进度自动通知')
    expect(v2.cause.llm.openRecommendations[0].isAiSuggested).toBe(true)
  })
})

describe('Wave1 ⑤ 深读四态可观测', () => {
  beforeEach(() => {
    loadedBatches.length = 0
    vi.mocked(generateTopicReportV2).mockClear()
    deepReadMock.mockClear()
    llmAvailableMock.mockReset()
    llmAvailableMock.mockReturnValue(false)
  })

  const baseReport = () => ({ id: 'w1-x', origin: 'custom', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' })

  it('LLM 未配置 → deepReadState=unavailable（不再是静默二值）', async () => {
    const next = await runTopicReportJob({ adapter: adapterWith([]), report: baseReport(), records: [complaint()], settings: { llmServerConfigured: false } })
    expect(/** @type {any} */ (next).reportV2.deepReadState).toBe('unavailable')
    expect(/** @type {any} */ (next).reportV2.cause.llm).toBeUndefined()
  })

  it('深读成功 → deepReadState=applied', async () => {
    llmAvailableMock.mockReturnValueOnce(true)
    const next = await runTopicReportJob({ adapter: adapterWith([]), report: baseReport(), records: [complaint()], settings: { llmServerConfigured: true } })
    expect(/** @type {any} */ (next).reportV2.deepReadState).toBe('applied')
  })

  it('深读 throw → deepReadState=failed + deepReadError 落装（不再只 console.warn）', async () => {
    llmAvailableMock.mockReturnValueOnce(true)
    deepReadMock.mockRejectedValueOnce(new Error('LLM 网关 502'))
    const next = await runTopicReportJob({ adapter: adapterWith([]), report: baseReport(), records: [complaint()], settings: { llmServerConfigured: true } })
    expect(/** @type {any} */ (next).reportV2.deepReadState).toBe('failed')
    expect(/** @type {any} */ (next).reportV2.deepReadError).toContain('502')
    expect(/** @type {any} */ (next).status).toBe('ready')
  })

  it('深读返回 null（产物全非法/空引语护栏）→ deepReadState=invalid_output', async () => {
    llmAvailableMock.mockReturnValueOnce(true)
    deepReadMock.mockResolvedValueOnce(null)
    const next = await runTopicReportJob({ adapter: adapterWith([]), report: baseReport(), records: [complaint()], settings: { llmServerConfigured: true } })
    expect(/** @type {any} */ (next).reportV2.deepReadState).toBe('invalid_output')
  })
})

describe('Wave0 T2.1 报告链 tracedIndex 渠道排噪（12-07 拍板：与推荐链同口径）', () => {
  beforeEach(() => {
    loadedBatches.length = 0 // 模块级批次队列清空（防前 describe 残留批次串扰）
    vi.mocked(generateTopicReportV2).mockClear()
    deepReadMock.mockClear()
    llmAvailableMock.mockReset()
    llmAvailableMock.mockReturnValue(false)
  })

  /** 非 callback 渠道 + 未溯源 + 非满分 → 拍板后应剔除（现状 C 分支漏进报告） */
  const noise = () => postUse(6, {
    id: 'pu-noise-1',
    commentText: '不好用',
    extra: { channel: 'console' },
  })
  /** callback 渠道（投诉回访）→ 保留 */
  const callback = () => postUse(6, {
    id: 'pu-cb-1',
    commentText: '回访反馈未解决',
    extra: { channel: 'callback' },
  })

  it('非 callback 未溯源用后即评 → 剔除；callback 与工单保留', async () => {
    const records = [
      noise(),
      callback(),
      complaint(),
    ]
    const report = { id: 'w0-1', origin: 'custom', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    loadedBatches.push(records)
    await runTopicReportJob({ adapter: adapterWith(records), report })
    const passed = /** @type {any[]} */ (vi.mocked(generateTopicReportV2).mock.calls[0][0].records)
    const ids = passed.map((r) => r.id)
    expect(ids).not.toContain('pu-noise-1')
    expect(ids).toContain('pu-cb-1')
    expect(passed.some((r) => r.dataSourceType === 'complaint_ticket')).toBe(true)
  })

  it('命中溯源索引的非 callback 用后即评 → 保留（省代表回访/产品部溯源覆盖客户）', async () => {
    const records = [
      postUse(6, { id: 'pu-traced-1', commentText: '短信评分但客户已被溯源', extra: { channel: 'sms', customerName: '甲公司', product: '云主机' } }),
      noise(),
      complaint(),
    ]
    const report = { id: 'w0-2', origin: 'custom', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    loadedBatches.push(records)
    // 溯源索引：甲公司+云主机 无 code → name|product 联合键命中
    const tracedIndex = buildTracedCustomerIndex([
      { customerName: '甲公司', productName: '云主机' },
    ])
    await runTopicReportJob({ adapter: adapterWith(records), report, tracedIndex })
    const passed = /** @type {any[]} */ (vi.mocked(generateTopicReportV2).mock.calls[0][0].records)
    const ids = passed.map((r) => r.id)
    expect(ids).toContain('pu-traced-1')
    expect(ids).not.toContain('pu-noise-1')
  })

  it('溯源数据源全不可用（空索引）→ 非 callback 用后即评全剔（诚实收缩，不静默放行）', async () => {
    const records = [
      noise(),
      callback(),
      complaint(),
    ]
    const report = { id: 'w0-3', origin: 'custom', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    loadedBatches.push(records)
    await runTopicReportJob({ adapter: adapterWith(records), report })
    const passed = /** @type {any[]} */ (vi.mocked(generateTopicReportV2).mock.calls[0][0].records)
    const ids = passed.map((r) => r.id)
    expect(ids).not.toContain('pu-noise-1')
    expect(ids).toContain('pu-cb-1')
    expect(passed.some((r) => r.dataSourceType === 'complaint_ticket')).toBe(true)
  })
})

describe('Wave3 ② 双版本报告（keywords 非空 → reportV2 + reportV2Full）', () => {
  beforeEach(() => {
    vi.mocked(generateTopicReportV2).mockClear()
    deepReadMock.mockClear()
    llmAvailableMock.mockReset()
    llmAvailableMock.mockReturnValue(false)
    loadedBatches.length = 0
  })

  it('LLM 卡 keywords 非空 → 第二次调用 keywordsMode=true 产全量版 reportV2Full', async () => {
    const records = [complaint(), complaint()]
    const report = {
      id: 'w3-1', origin: 'custom', status: 'generating',
      topic: { type: 'product_issue', title: '安全组生效问题', product: '虚拟私有云', keywords: ['安全组'] },
      period: {},
    }
    loadedBatches.push(records)
    const next = /** @type {any} */ (await runTopicReportJob({ adapter: adapterWith(records), report }))
    const calls = vi.mocked(generateTopicReportV2).mock.calls
    expect(calls.length).toBe(2)
    expect(calls[0][0].keywordsMode).toBeUndefined()
    expect(calls[1][0].keywordsMode).toBe(true)
    // 全量版产物嵌套在 reportV2 内（saveTopicReport 随 reportV2 一并持久化）
    expect(next.reportV2.reportV2Full).toBeTruthy()
  })

  it('keywords 空 → 只产样本版（不二次调用）', async () => {
    const records = [complaint(), complaint()]
    const report = {
      id: 'w3-2', origin: 'custom', status: 'generating',
      topic: { type: 'product_issue', title: '安全组生效问题', product: '虚拟私有云', keywords: [] },
      period: {},
    }
    loadedBatches.push(records)
    await runTopicReportJob({ adapter: adapterWith(records), report })
    expect(vi.mocked(generateTopicReportV2).mock.calls.length).toBe(1)
  })

  it('非 LLM 卡（无 keywords 字段）→ 不产全量版（规则卡单版本保持）', async () => {
    const records = [complaint(), complaint()]
    const report = {
      id: 'w3-3', origin: 'custom', status: 'generating',
      topic: { type: 'product_issue', title: '带宽', product: '弹性公网IP', problemKey: '带宽限速' },
      period: {},
    }
    loadedBatches.push(records)
    await runTopicReportJob({ adapter: adapterWith(records), report })
    expect(vi.mocked(generateTopicReportV2).mock.calls.length).toBe(1)
  })
})
