import { describe, expect, it } from 'vitest'
import { collectVoiceEvidence } from './collectEvidence.js'
import { buildConclusionData, buildEvidencePanelData, decisionWindowV2 } from './conclusion.js'
import { generateTopicReportV2 } from './generateReport.js'

const topic = { id: 'product:弹性公网IP:带宽限速', type: 'product_issue', product: '弹性公网IP', problemKey: '带宽限速' }

function makeRecord(id, overrides = {}) {
  return {
    id,
    ticketId: `T-${id}`,
    product: '弹性公网IP',
    problemType: '带宽限速',
    importMonth: '2026-10',
    dataSourceType: 'complaint_ticket',
    ratingScore: 1,
    ...overrides,
  }
}

describe('decisionWindowV2', () => {
  it('≥6 月窗：近期 4 个月 vs 基线其余', () => {
    const w = decisionWindowV2({ customFromMonth: '2026-05', customToMonth: '2026-10' }, [])
    expect(w.recent).toEqual(['2026-07', '2026-08', '2026-09', '2026-10'])
    expect(w.baseline).toEqual(['2026-05', '2026-06'])
  })
  it('3-5 月窗对半分', () => {
    const w = decisionWindowV2({ customFromMonth: '2026-08', customToMonth: '2026-10' }, [])
    expect(w.recent).toEqual(['2026-09', '2026-10'])
    expect(w.baseline).toEqual(['2026-08'])
  })
})

describe('buildConclusionData 数字对拍（守卫：四格全部可手工复算）', () => {
  // 窗口 2026-05..10（6 个月）：专题 10 条（近期 4 月内 6 条 / 基线 4 条），
  // 同产品其他问题 90 条 → 占比 10/100 = 10.0%
  const records = [
    ...Array.from({ length: 6 }, (_, i) => makeRecord(`m${i}`, { importMonth: '2026-07' })),
    ...Array.from({ length: 4 }, (_, i) => makeRecord(`b${i}`, { importMonth: '2026-05' })),
    ...Array.from({ length: 90 }, (_, i) => makeRecord(`o${i}`, { importMonth: '2026-08', problemType: '其他问题' })),
  ]
  const voice = collectVoiceEvidence({ topic, records })
  const conclusion = buildConclusionData({
    topic,
    voice,
    records,
    period: { customFromMonth: '2026-05', customToMonth: '2026-10' },
  })

  it('样本量对拍 = matched 数', () => {
    expect(conclusion.metrics.sampleSize).toBe(10)
    expect(voice.total).toBe(10)
  })

  it('负向率对拍 = 负向计数 / 样本（satisfaction=1 全负向）', () => {
    expect(conclusion.metrics.negativeRate).toBe(1)
  })

  it('环比对拍：近期 4 月计数 vs 基线计数', () => {
    expect(conclusion.metrics.recentCount).toBe(6)
    expect(conclusion.metrics.baselineCount).toBe(4)
  })

  it('占比对拍（口径⑤）= matched / 同产品全集', () => {
    expect(conclusion.metrics.shareRatioText).toBe('10.0%')
    expect(conclusion.metrics.sameProductTotal).toBe(100)
  })

  it('标题占位态如实标注（LLM 命名待启用）', () => {
    expect(conclusion.title).toBe('弹性公网IP · 带宽限速')
    expect(conclusion.titlePolishedByLlm).toBe(false)
  })

  it('结论句第二步为空（第三步 LLM 接入）', () => {
    expect(conclusion.headline).toBe('')
  })
})

describe('buildEvidencePanelData', () => {
  it('环比明细 + 尖峰月打标（口径⑥）', () => {
    const monthCounts = { '2026-05': 100, '2026-06': 100, '2026-07': 100, '2026-08': 28000 }
    const voice = { dimensions: {}, sourceResonance: { rows: [] }, total: 4, negativeCount: 1, distinctCustomerCount: 2 }
    /** @type {any} 只传 monthCounts 的最小 fixture（宽类型惯例同 generateReport.test.js） */
    const conclusion = { monthCounts }
    const panel = buildEvidencePanelData({ voice, conclusion })
    expect(panel.monthOverMonth).toHaveLength(3)
    const spikeRow = panel.monthOverMonth.find((row) => row.month === '2026-08')
    expect(spikeRow?.delta).toBe(27900)
    expect(spikeRow?.importBatchArtifact).toBe(true)
    expect(panel.spikeMonth).toBe('2026-08')
    const normalRow = panel.monthOverMonth.find((row) => row.month === '2026-07')
    expect(normalRow?.importBatchArtifact).toBe(false)
  })

  it('维度分布：problem 无 journeyL1 冒充（口径②传导）', () => {
    const records = [
      makeRecord('1', { problemType: '', journeyL1: '使用中', painPoint: '带宽限速，需要提升' }),
      makeRecord('2', { problemType: '', journeyL1: '使用中', painPoint: '带宽限速，需要提升' }),
    ]
    const voice = collectVoiceEvidence({ topic, records })
    const problemRows = voice.dimensions.problem
    expect(problemRows).toEqual([]) // 无真实问题类型 → 如实为空，不冒充
    expect(voice.dimensions.journeyL1).toEqual([{ name: '使用中', count: 2 }])
  })
})

describe('generateTopicReportV2 ①⑤装配', () => {
  it('报告对象含 conclusion + evidencePanel', async () => {
    const records = [makeRecord('1'), makeRecord('2', { importMonth: '2026-09' })]
    const report = await generateTopicReportV2({
      topic,
      records,
      period: { customFromMonth: '2026-05', customToMonth: '2026-10' },
    })
    expect(report.version).toBe(2)
    /** @type {any} evidencePanel 字段访问（宽类型惯例，voice 同族先例） */
    const panel = report.evidencePanel
    expect(report.conclusion.metrics.sampleSize).toBe(2)
    expect(panel.bySource).toHaveLength(1)
    expect(panel.monthOverMonth.length).toBeLessThanOrEqual(2)
  })
})
