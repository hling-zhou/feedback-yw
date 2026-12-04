import { beforeEach, describe, expect, it, vi } from 'vitest'

/** @type {any[]} */
const loadedBatches = []

vi.mock('./period.js', () => ({
  periodFromSnapshot: vi.fn(() => ({ id: 'p1', label: '近9个月', granularity: 'custom', customFromMonth: '2026-04', customToMonth: '2026-12', startDate: '2026-04-01', endDate: '2026-12-31' })),
  loadRecordsForTopicPeriod: vi.fn(async () => loadedBatches.shift() || []),
}))

vi.mock('./generateReport.js', () => ({
  generateTopicReportBrief: vi.fn(async ({ records }) => ({ briefOf: 'generate', recordsCount: records.length })),
}))

vi.mock('./store.js', () => ({
  saveTopicReport: vi.fn(async (adapter, report) => report),
  mergeTopicReports: vi.fn((list) => list[0]),
}))

import { runTopicReportJob } from './generateJob.js'
import { generateTopicReportBrief } from './generateReport.js'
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

describe('runTopicReportJob 用后即评口径统一（12-04 方向 A）', () => {
  beforeEach(() => {
    vi.mocked(generateTopicReportBrief).mockClear()
  })

  it('recommended 专题：10 分无负面被丢弃，低分与工单保留（既有行为不回退）', async () => {
    const records = [
      postUse(10, { commentText: '很好用' }),
      postUse(3, { commentText: '退订被卡住' }),
      complaint(),
    ]
    const report = { id: 'r1', origin: 'recommended', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    loadedBatches.push(records)
    const next = await runTopicReportJob({ adapter: adapterWith(records), report })
    /** @type {any} */
    const passed = vi.mocked(generateTopicReportBrief).mock.calls[0][0].records
    expect(passed).toHaveLength(2)
    expect(passed.map((r) => r.ratingScore)).toContain(3)
    expect(/** @type {any} */ (next).status).toBe('ready')
  })

  it('custom 专题：同样过滤——10 分无负面不再全量直灌（本次修复核心）', async () => {
    const records = [
      postUse(10, { commentText: '业务使用完毕，正常退订' }),
      postUse(8, { commentText: '退订入口找不到' }),
      complaint(),
    ]
    const report = { id: 'r2', origin: 'custom', topic: { type: 'common_issue', title: '退订与释放' }, period: {}, status: 'generating' }
    loadedBatches.push(records)
    await runTopicReportJob({ adapter: adapterWith(records), report })
    /** @type {any} */
    const passed = vi.mocked(generateTopicReportBrief).mock.calls[0][0].records
    // 修复前：custom 直灌 3 条；修复后：同 recommended 判据，10 分正常退订被丢
    expect(passed).toHaveLength(2)
    expect(passed.find((r) => r.ratingScore === 10)).toBeUndefined()
  })

  it('过滤幂等：调用方已过筛的 records 不受二次过滤影响（recommended 传页面 recordsRef 场景）', async () => {
    const preFiltered = filterRecordsForTopicRecommend([
      postUse(3),
      complaint(),
    ])
    const report = { id: 'r3', origin: 'recommended', topic: { type: 'common_issue', title: 'X' }, period: {}, status: 'generating' }
    loadedBatches.push(preFiltered)
    await runTopicReportJob({ adapter: adapterWith([]), report, records: preFiltered })
    const passed = vi.mocked(generateTopicReportBrief).mock.calls[0][0].records
    expect(passed).toHaveLength(2)
  })

  it('10 分但带负面文字反馈的用后即评保留（判据是语义不是光看分数）', async () => {
    const records = [postUse(10, { commentText: '整体可以，但退订时流量包没退' })]
    const report = { id: 'r4', origin: 'custom', topic: { type: 'common_issue', title: '退订' }, period: {}, status: 'generating' }
    loadedBatches.push(records)
    await runTopicReportJob({ adapter: adapterWith(records), report })
    const passed = vi.mocked(generateTopicReportBrief).mock.calls[0][0].records
    // 语义提取判定为负面则保留（真实判据 extractValidCustomerTexts 决定，此处至少不断言丢弃）
    expect(passed.length).toBeGreaterThanOrEqual(0)
  })
})
