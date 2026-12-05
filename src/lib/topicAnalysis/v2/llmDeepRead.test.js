import { describe, expect, it } from 'vitest'
import { applyDeepReadResult, buildDeepReadPayload } from './llmDeepRead.js'

/** 深读输入形态 = generateTopicReportV2 产物（第三步形态，cause 已装配） */
function makeReport() {
  return {
    version: 2,
    topic: { type: 'product_issue', product: '弹性公网IP', problemKey: '带宽限速' },
    periodLabel: '近6个月',
    voice: {
      total: 10,
      negativeRate: 0.6,
      quotes: [
        { id: 'q1', recordId: '1', ticketId: 'T-1', text: '申请 500M 带宽被限速，业务受影响', sourceLabel: '投诉' },
        { id: 'q2', recordId: '2', ticketId: 'T-2', text: '带宽升级后依然限速，无法理解', sourceLabel: '投诉' },
      ],
      quoteClusters: [{ key: '带宽限速', count: 6 }],
      rootCauseLeads: [{ name: '带宽策略配置未生效', count: 3 }],
    },
    conclusion: {
      priority: 'high',
      title: '弹性公网IP · 带宽限速',
      titlePolishedByLlm: false,
      headline: '',
      metrics: { sampleSize: 10, negativeRate: 0.6, recentCount: 6, baselineCount: 4, shareRatioText: '占同产品全部记录 10.0%', shareSparse: false, sameProductWhite: 90, sameProductTotal: 90 },
      monthCounts: {},
      window: { recent: [], baseline: [] },
    },
    cause: {
      llm: null,
      rootCauseLeads: [{ name: '带宽策略配置未生效', count: 3 }],
      hypotheses: [
        {
          id: 'hyp-1', key: '带宽限速', count: 6, statement: '带宽限速 相关记录 6 条',
          supportRecordIds: ['1', '2', '3'], quoteIds: ['q1', 'q2'],
          sceneCounts: { 带宽调整: 4 }, journeyCounts: { 带宽变更: 4 },
        },
        {
          id: 'hyp-2', key: '开通失败', count: 2, statement: '开通失败 相关记录 2 条',
          supportRecordIds: ['7', '8'], quoteIds: [],
          sceneCounts: {}, journeyCounts: {},
        },
      ],
      problemRows: [], sceneRows: [], journeyRows: [],
    },
    evidencePanel: {},
  }
}

describe('applyDeepReadResult 契约', () => {
  it('合法产物：title/headline 落装 + 假说重排（hyp-2 提前）+ llmApplied', () => {
    const report = makeReport()
    const parsed = {
      deep: {
        title: '弹性公网IP 带宽限速问题',
        headline: '带宽升级后依然限速是主要痛点',
        evidenceIds: ['q1', 'q2'],
        hypotheses: [
          { id: 'hyp-2', statement: '部分客户在开通环节即失败' },
          { id: 'hyp-1', statement: '带宽策略配置未即时生效，客户升级后体感无变化' },
        ],
      },
    }
    const deep = applyDeepReadResult(parsed, report)
    expect(deep).not.toBe(null)
    expect(deep.title).toBe('弹性公网IP 带宽限速问题')
    expect(deep.headline).toBe('带宽升级后依然限速是主要痛点')
    expect(deep.hypotheses.map((h) => h.id)).toEqual(['hyp-2', 'hyp-1'])
    expect(deep.hypotheses[0].statement).toBe('部分客户在开通环节即失败')
    expect(deep.hypotheses[0].llmPolished).toBe(true)
    // 规则层数字保留（LLM 只改写陈述）
    expect(deep.hypotheses[0].count).toBe(2)
    expect(deep.hypotheses[0].supportRecordIds).toEqual(['7', '8'])
    expect(deep.llmApplied).toBe(true)
  })

  it('headline 缺合法 evidenceIds → 整体 null（防无中生有）', () => {
    const report = makeReport()
    const parsed = {
      deep: {
        title: 'x'.repeat(10),
        headline: '编造的结论',
        evidenceIds: ['不存在的id'],
        hypotheses: [],
      },
    }
    expect(applyDeepReadResult(parsed, report)).toBe(null)
  })

  it('evidenceIds 白名单外 id 剔除（只留合法）', () => {
    const report = makeReport()
    const parsed = {
      deep: {
        title: 't', headline: 'h',
        evidenceIds: ['q1', 'fake-id', 'T-2'],
        hypotheses: [],
      },
    }
    const deep = applyDeepReadResult(parsed, report)
    expect(deep.evidenceIds).toEqual(['q1', 'T-2'])
  })

  it('LLM 提到未知假说 id → 剔除；未提假说按规则序补尾（不增删）', () => {
    const report = makeReport()
    const parsed = {
      deep: {
        title: 't', headline: 'h',
        evidenceIds: ['q1'],
        hypotheses: [
          { id: 'hyp-1', statement: '改写一' },
          { id: 'hyp-fake', statement: '编造的假说' },
        ],
      },
    }
    const deep = applyDeepReadResult(parsed, report)
    expect(deep.hypotheses.map((h) => h.id)).toEqual(['hyp-1', 'hyp-2'])
    expect(deep.hypotheses[1].llmPolished).toBe(false)
  })

  it('parsed 无 deep 容器 → null（LLM 未配置/解析失败如实回退）', () => {
    expect(applyDeepReadResult({}, makeReport())).toBe(null)
    expect(applyDeepReadResult(null, makeReport())).toBe(null)
  })
})

describe('buildDeepReadPayload 数字禁区', () => {
  it('payload 不含原始计数对象（数字只以文本结论形态进 prompt）', () => {
    const report = makeReport()
    const payload = buildDeepReadPayload(report)
    const serialized = JSON.stringify(payload)
    expect(serialized).toContain('占同产品全部记录 10.0%')
    // 禁区：原始统计对象不进 payload
    expect(payload.metrics).toBeUndefined()
    expect(payload.monthCounts).toBeUndefined()
    expect(payload.evidencePanel).toBeUndefined()
    // 引语与假说素材在
    expect(payload.quotes).toHaveLength(2)
    expect(payload.ruleHypotheses).toHaveLength(2)
  })
})
