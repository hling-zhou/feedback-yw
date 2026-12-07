import { describe, expect, it, vi } from 'vitest'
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

describe('Wave0 T0.4 空引语护栏', () => {
  it('voice.quotes 空 → 不发 LLM 调用直接返 null（省 token，不可用态如实标注）', async () => {
    vi.resetModules()
    const llmChatCompletion = vi.fn()
    const isLlmAvailable = vi.fn(() => true)
    vi.doMock('../../llmClient.js', () => ({
      getLlmCompletionText: vi.fn(),
      isLlmAvailable,
      llmChatCompletion,
      parseLlmMessageContent: vi.fn(),
    }))
    const { deepReadTopicWithLlm } = await import('./llmDeepRead.js')
    const report = makeReport()
    report.voice.quotes = []
    const deep = await deepReadTopicWithLlm(report, { model: 'test' })
    expect(deep).toBe(null)
    expect(llmChatCompletion).not.toHaveBeenCalled()
    vi.doUnmock('../../llmClient.js')
    vi.resetModules()
  })

  it('quotes 非空 → 照常调用（回归）', async () => {
    vi.resetModules()
    const llmChatCompletion = vi.fn(async () => ({
      choices: [{ message: { content: JSON.stringify({
        deep: { title: '安全组配置问题', headline: '规则配置后不生效是主要痛点', evidenceIds: ['q1'], hypotheses: [{ id: 'hyp-1', statement: '带宽策略配置未即时生效' }] },
      }) } }],
    }))
    vi.doMock('../../llmClient.js', () => ({
      getLlmCompletionText: (data) => data.choices[0].message.content,
      isLlmAvailable: () => true,
      llmChatCompletion,
      parseLlmMessageContent: (text) => JSON.parse(text),
    }))
    const { deepReadTopicWithLlm } = await import('./llmDeepRead.js')
    const deep = await deepReadTopicWithLlm(makeReport(), { model: 'test' })
    expect(llmChatCompletion).toHaveBeenCalledTimes(1)
    expect(deep.llmApplied).toBe(true)
    vi.doUnmock('../../llmClient.js')
    vi.resetModules()
  })
})

describe('Wave1 ③④ 深读契约扩展', () => {
  it('③ countText 进 payload：假说带「N 条记录佐证」文本结论（D4 拉齐，LLM 只转述）', () => {
    const report = makeReport()
    const payload = buildDeepReadPayload(report)
    expect(payload.ruleHypotheses[0].countText).toBe('6 条记录佐证')
    expect(payload.ruleHypotheses[1].countText).toBe('2 条记录佐证')
    // 裸 count 数字仍不透出（数字禁区不变）
    expect(payload.ruleHypotheses[0].count).toBeUndefined()
  })

  it('③ openHypotheses：LLM 可提维度外假说——必须锚引语白名单 + ≤3 条', () => {
    const report = makeReport()
    const parsed = {
      deep: {
        title: 't', headline: 'h',
        evidenceIds: ['q1'],
        hypotheses: [{ id: 'hyp-1', statement: '改写一' }],
        openHypotheses: [
          { statement: '计费侧配额未同步导致客户感知与控制台不一致', evidenceIds: ['q1', 'q2'] },
          { statement: '该描述未锚引语，应被剔除', evidenceIds: ['fake-id'] },
          { statement: '第三条合法开放假说', evidenceIds: ['q2'] },
          { statement: '第四条超限应被截断', evidenceIds: ['q1'] },
        ],
      },
    }
    const deep = applyDeepReadResult(parsed, report)
    expect(deep.openHypotheses).toHaveLength(3)
    expect(deep.openHypotheses[0].statement).toContain('计费侧配额')
    expect(deep.openHypotheses[0].evidenceIds).toEqual(['q1', 'q2'])
    expect(deep.openHypotheses.every((h) => h.statement.includes('假设') || h.isHypothesis === true)).toBe(true)
    // 未提开放假说 → 空数组（字段恒在，消费方形态稳定）
    const deep2 = applyDeepReadResult({ deep: { title: 't', headline: 'h', evidenceIds: ['q1'], hypotheses: [] } }, makeReport())
    expect(deep2.openHypotheses).toEqual([])
  })

  it('③ openHypotheses 非数组/无合法项 → 空数组，整体不 null（主假说链不受污染）', () => {
    const report = makeReport()
    const parsed = {
      deep: {
        title: 't', headline: 'h', evidenceIds: ['q1'],
        hypotheses: [{ id: 'hyp-1', statement: 'x' }],
        openHypotheses: '乱来',
      },
    }
    const deep = applyDeepReadResult(parsed, report)
    expect(deep).not.toBe(null)
    expect(deep.openHypotheses).toEqual([])
  })

  it('④ openRecommendations：LLM 可提维度外建议——必须锚真实记录 id 白名单 + ≤5 条 + AI 标注', () => {
    const report = makeReport()
    const parsed = {
      deep: {
        title: 't', headline: 'h', evidenceIds: ['q1'],
        hypotheses: [{ id: 'hyp-1', statement: 'x' }],
        openRecommendations: [
          { text: '对配额类工单增加审批进度的自动通知，减少重复催单', evidenceIds: ['q1', '2'] },
          { text: '未锚任何真实 id 的建议，应被剔除', evidenceIds: ['fake-id'] },
          { text: '第二条合法建议', evidenceIds: ['q2'] },
          { text: '第三条合法建议', evidenceIds: ['T-1'] },
          { text: '第四条合法建议', evidenceIds: ['1'] },
          { text: '第五条合法建议', evidenceIds: ['q2', 'q1'] },
          { text: '第六条超限应被截断', evidenceIds: ['q1'] },
        ],
      },
    }
    const deep = applyDeepReadResult(parsed, report)
    expect(deep.openRecommendations).toHaveLength(5)
    expect(deep.openRecommendations[0].text).toContain('审批进度的自动通知')
    expect(deep.openRecommendations[0].evidenceIds).toEqual(['q1', '2'])
    expect(deep.openRecommendations.every((r) => r.isAiSuggested === true)).toBe(true)
    // 去重：同文本第二条出现应被跳过
    const deep2 = applyDeepReadResult({
      deep: {
        title: 't', headline: 'h', evidenceIds: ['q1'], hypotheses: [],
        openRecommendations: [
          { text: '完全相同的建议文本', evidenceIds: ['q1'] },
          { text: '完全相同的建议文本', evidenceIds: ['q2'] },
        ],
      },
    }, makeReport())
    expect(deep2.openRecommendations).toHaveLength(1)
  })

  it('④ openRecommendations 非数组/无合法项 → 空数组，整体不 null', () => {
    const report = makeReport()
    const parsed = {
      deep: {
        title: 't', headline: 'h', evidenceIds: ['q1'],
        hypotheses: [{ id: 'hyp-1', statement: 'x' }],
        openRecommendations: [{ text: '无依据', evidenceIds: [] }],
      },
    }
    const deep = applyDeepReadResult(parsed, report)
    expect(deep).not.toBe(null)
    expect(deep.openRecommendations).toEqual([])
  })
})
