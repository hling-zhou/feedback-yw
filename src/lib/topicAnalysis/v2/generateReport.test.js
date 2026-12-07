import { describe, expect, it } from 'vitest'
import { collectVoiceEvidence, quoteText, recordMatchesTopic } from './collectEvidence.js'
import { generateTopicReportV2, loadFullRecordsForEvidence } from './generateReport.js'

const topic = { id: 'product:弹性公网IP:带宽限速', type: 'product_issue', product: '弹性公网IP', problemKey: '带宽限速' }

function makeRecord(id, overrides = {}) {
  return {
    id,
    ticketId: `T-${id}`,
    product: '弹性公网IP',
    problemType: '带宽限速',
    customerQuote: '',
    rawText: '',
    ...overrides,
  }
}

describe('collectVoiceEvidence', () => {
  it('matchedRecordIds 全量暴露（不裁上限）', () => {
    const records = Array.from({ length: 12 }, (_, i) => makeRecord(String(i + 1)))
    const voice = collectVoiceEvidence({ topic, records })
    expect(voice.matchedRecordIds).toHaveLength(12)
  })

  it('引语回退链最后吃到 rawText 原文', () => {
    expect(quoteText(makeRecord('1', { rawText: '申请 500M 带宽被限速，业务受影响' }))).toBe('申请 500M 带宽被限速，业务受影响')
    expect(quoteText(makeRecord('2', { customerQuote: '客服承诺当天解决', rawText: 'ignored' }))).toBe('客服承诺当天解决')
  })

  it('代表引述采自 rawText（full 语料升级后）', () => {
    const voice = collectVoiceEvidence({
      topic,
      records: [makeRecord('1', { rawText: '申请 500M 带宽被限速，业务受影响' })],
    })
    expect(voice.quotes[0]?.text).toBe('申请 500M 带宽被限速，业务受影响')
  })

  it('非本产品记录不匹配', () => {
    expect(recordMatchesTopic(makeRecord('1', { product: '云主机' }), topic)).toBe(false)
  })

  it('根因线索走 normalize 口径（占位前缀剥离）', () => {
    const voice = collectVoiceEvidence({
      topic,
      records: [
        makeRecord('1', { rootCauseReview: '工单未定位到具体问题原因，仅记录客户反馈' }),
        makeRecord('2', { rootCause: '带宽策略配置错误' }),
      ],
    })
    expect(voice.rootCauseLeads).toEqual([{ name: '带宽策略配置错误', count: 1 }])
  })

  it('来源共振行 + 月计数', () => {
    const voice = collectVoiceEvidence({
      topic,
      records: [
        makeRecord('1', { importMonth: '2026-10', dataSourceType: 'complaint_ticket' }),
        makeRecord('2', { importMonth: '2026-10', dataSourceType: 'consultation_ticket' }),
      ],
    })
    expect(voice.monthCounts).toEqual({ '2026-10': 2 })
    expect(voice.sourceResonance.rows).toHaveLength(2)
  })
})

describe('generateTopicReportV2 二次拉取（保护三则）', () => {
  const baseRecords = [
    makeRecord('1', { importMonth: '2026-10' }),
    makeRecord('2', { importMonth: '2026-11' }),
  ]

  it('有 listRecordsByIds 能力 → full 语料进引语（corpus=full）', async () => {
    const fullRecords = [
      makeRecord('1', { importMonth: '2026-10', rawText: '申请 500M 带宽被限速' }),
      makeRecord('2', { importMonth: '2026-11', rawText: '带宽限速，请求提升' }),
    ]
    const adapter = {
      async listRecordsByIds(ids, fields) {
        expect(fields).toBe('full')
        return fullRecords.filter((r) => ids.includes(String(r.id)))
      },
    }
    const report = await generateTopicReportV2({ adapter, topic, records: baseRecords })
    expect(report.corpus).toBe('full')
    expect(report.fullRecordCount).toBe(2)
    expect(report.voice.quotes.some((q) => q.text.includes('申请 500M'))).toBe(true)
  })

  it('保护①：adapter 无能力 → 回退 list 形态（功能完整降级）', async () => {
    const report = await generateTopicReportV2({ adapter: {}, topic, records: baseRecords })
    expect(report.corpus).toBe('list')
    expect(report.voice.total).toBe(2)
  })

  it('保护②：matched 超上限放弃二次拉取', { timeout: 20000 }, async () => {
    let called = false
    const adapter = {
      async listRecordsByIds() { called = true; return [] },
    }
    const many = Array.from({ length: 5001 }, (_, i) => makeRecord(String(i + 1)))
    const report = await generateTopicReportV2({ adapter, topic, records: many })
    expect(called).toBe(false)
    expect(report.corpus).toBe('list')
  })

  it('保护③：拉取抛错静默回退 list', async () => {
    const adapter = {
      async listRecordsByIds() { throw new Error('boom') },
    }
    const report = await generateTopicReportV2({ adapter, topic, records: baseRecords })
    expect(report.corpus).toBe('list')
    expect(report.voice.total).toBe(2)
  })

  it('loadFullRecordsForEvidence 空 ids 不调用', async () => {
    let called = false
    const adapter = { async listRecordsByIds() { called = true; return [] } }
    expect(await loadFullRecordsForEvidence(adapter, [])).toEqual([])
    expect(called).toBe(false)
  })
})

describe('generateTopicReportV2 explicitRecordIds（12-05 聚题指派集直进）', () => {
  it('指派集外的记录不进报告——id 交集过滤取代关键词匹配', async () => {
    const records = [
      makeRecord('in-1', { importMonth: '2026-10', problemType: '带宽限速' }),
      makeRecord('in-2', { importMonth: '2026-11', problemType: '带宽限速' }),
      makeRecord('in-3', { importMonth: '2026-11', problemType: '带宽限速' }),
      // 交集外：id 不在指派集——即使关键词完全匹配也被排除（聚题指派保真）
      makeRecord('out-1', { importMonth: '2026-10', problemType: '带宽限速' }),
    ]
    const report = await generateTopicReportV2({
      topic,
      records,
      explicitRecordIds: ['in-1', 'in-2', 'in-3'],
    })
    expect(report.voice.total).toBe(3)
    expect(report.voice.matchedRecordIds).toEqual(['in-1', 'in-2', 'in-3'])
  })

  it('full 二次拉取形态下同样不打回关键词匹配（explicit 时 reMatched 跳过）', async () => {
    const fullRecords = [
      makeRecord('in-1', { importMonth: '2026-10', rawText: '指派集内原文' }),
      makeRecord('in-2', { importMonth: '2026-11', rawText: '指派集内原文2' }),
      makeRecord('in-3', { importMonth: '2026-11', rawText: '指派集内原文3' }),
    ]
    const adapter = {
      async listRecordsByIds(ids) {
        return fullRecords.filter((r) => ids.includes(String(r.id)))
      },
    }
    const report = await generateTopicReportV2({
      adapter,
      topic,
      records: fullRecords,
      explicitRecordIds: ['in-1', 'in-2', 'in-3'],
    })
    expect(report.corpus).toBe('full')
    expect(report.fullRecordCount).toBe(3)
  })

  // 12-07 Wave 0 核心红测：部署端空报告根因（双重过滤）的最小复现——
  // LLM 人话标题分词后的关键词层（含「不可核验」等否定词），记录原话必不含 →
  // 现状 collectVoiceEvidence 对指派集再跑 recordMatchesTopic → matched=0 → 空素材成功报告。
  it('Wave0 核心红测：指派集 6 条 + 记录原话不含标题分词 → 全部直取（现状双重过滤归零）', async () => {
    const llmTopic = {
      id: 'llm:secgroup',
      type: 'product_issue',
      product: '虚拟私有云',
      title: '安全组配置生效不可核验',
      problemKey: '安全组配置生效不可核验',
      query: '安全组配置生效不可核验',
    }
    const records = Array.from({ length: 6 }, (_, i) => makeRecord(String(i + 1), {
      product: '虚拟私有云',
      problemType: '使用问题',
      rawText: '客户反馈安全组规则配置后不生效，业务访问异常，工单已处理',
      importMonth: '2026-11',
    }))
    const report = await generateTopicReportV2({
      topic: llmTopic,
      records,
      explicitRecordIds: ['1', '2', '3', '4', '5', '6'],
    })
    expect(report.voice.total).toBe(6)
    expect(report.voice.matchedRecordIds).toHaveLength(6)
    expect(report.voice.quotes.length).toBeGreaterThan(0)
  })

  // Wave0 第二调用点：full 语料重建分支（L93）——explicitIds 形态下 fullRecords 直取后
  // collectVoiceEvidence 不得再跑关键词过滤（现状：传回后 L163 又过滤一次 → total 归零）
  it('Wave0 红测：explicitIds + full 语料重建 → 不归零且 matchNote 为指派态', async () => {
    const llmTopic = {
      id: 'llm:secgroup',
      type: 'product_issue',
      product: '虚拟私有云',
      title: '安全组配置生效不可核验',
      problemKey: '安全组配置生效不可核验',
      query: '安全组配置生效不可核验',
    }
    const fullRecords = Array.from({ length: 6 }, (_, i) => makeRecord(String(i + 1), {
      product: '虚拟私有云',
      problemType: '使用问题',
      rawText: '客户反馈安全组规则配置后不生效，业务访问异常',
      importMonth: '2026-11',
    }))
    const adapter = {
      async listRecordsByIds(ids) {
        return fullRecords.filter((r) => ids.includes(String(r.id)))
      },
    }
    const report = await generateTopicReportV2({
      adapter,
      topic: llmTopic,
      records: fullRecords,
      explicitRecordIds: ['1', '2', '3', '4', '5', '6'],
    })
    expect(report.corpus).toBe('full')
    expect(report.fullRecordCount).toBe(6)
    expect(report.voice.total).toBe(6)
    expect(report.voice.matchNote).toContain('AI 聚题指派')
  })

  // Wave0 T0.3 回归：无 explicitIds 的关键词形态 matchNote 保持现状
  it('Wave0 回归：无 explicitIds 关键词形态 matchNote 不变', async () => {
    const records = [
      makeRecord('1', { importMonth: '2026-10' }),
      makeRecord('2', { importMonth: '2026-11' }),
    ]
    const report = await generateTopicReportV2({ topic, records })
    expect(report.voice.matchNote).not.toContain('AI 聚题指派')
  })
})
