import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyInsightResult, insightifyTopicBriefWithLlm } from './llmInsight.js'
import { buildTopicAnalysisChapters } from './buildTopicAnalysisChapters.js'

vi.mock('../llmClient.js', () => ({
  isLlmAvailable: vi.fn(),
  llmChatCompletion: vi.fn(),
  getLlmCompletionText: vi.fn((data) => data?.choices?.[0]?.message?.content || ''),
  parseLlmMessageContent: vi.fn((text) => JSON.parse(text)),
}))

import { isLlmAvailable, llmChatCompletion } from '../llmClient.js'

/** @returns {any} */
function briefFixture() {
  const brief = {
    topic: { title: '带宽限速', type: 'product_issue' },
    decision: {
      urgency: { level: 'P1' },
      action: { owner: '产品', what: '评估带宽策略', verify: '近期负向月均' },
      qualitative: { text: '弹性公网IP在调整带宽时遇到带宽限速', confidence: 'high' },
      attribution: { text: '用户路径/场景可能相关', confidence: 'medium' },
      metrics: { total: 8 },
    },
    evidenceIds: ['r1', 'r2'],
    sources: [
      { id: 'r1', ticketId: 'T-1' },
      { id: 'r2', ticketId: 'T-2' },
    ],
    quotes: [
      { id: 'r1', recordId: 'r1', ticketId: 'T-1', text: '申请调带宽时被限速' },
      { id: 'r2', recordId: 'r2', ticketId: 'T-2', text: '限速规则没人解释' },
    ],
    signalPack: {
      sample: { total: 8, negative: 3 },
      analysis: { scenarios: ['worsening'], monthCounts: {}, recentAvg: 2, baselineAvg: 1 },
      dimensions: {
        problem: { total: 8, rows: [{ name: '带宽限速', count: 6 }], top: { name: '带宽限速', count: 6 }, headShare: 0.75, concentrated: true },
        journeyL2: { total: 8, rows: [{ name: '调整带宽', count: 5 }], top: { name: '调整带宽', count: 5 }, headShare: 0.625, concentrated: true },
      },
      inventory: { openCount: 0, doneCount: 0, stoppedCount: 0, open: [] },
      splitSuggested: false,
    },
  }
  return { ...brief, analysis: buildTopicAnalysisChapters(brief) }
}

/** @param {any} [overrides] @returns {any} */
function llmOutput(overrides = {}) {
  return {
    insight: {
      conclusion: '带宽调整流程的限速策略与用户预期存在系统性落差',
      happenedNarrative: '用户在调整带宽时反复遭遇限速，原话集中在申请后未生效与规则不透明。',
      whyHappenedNarrative: '（假设）限速默认策略与用户选配规格的联动说明不足，导致预期落差。',
      hypothesisOrder: ['hyp-journeyL2'],
      clusters: [{ label: '申请后未生效', quoteIds: ['r1', 'r2'] }],
      recommendations: [{ id: 'rec-follow', text: '先核对带宽调整工单的生效时长口径，再评估是否改产品。' }],
      ...overrides.insight,
    },
    evidenceIds: ['T-1', 'r2'],
    ...overrides,
  }
}

describe('applyInsightResult（契约校验，纯函数）', () => {
  it('合法输出完整落装：conclusion/叙事/重排/簇/建议细节', () => {
    const brief = briefFixture()
    /** @type {any} */
    const result = applyInsightResult(llmOutput(), brief)
    expect(result).toBeTruthy()
    expect(result.conclusion).toBe('带宽调整流程的限速策略与用户预期存在系统性落差')
    expect(result.evidenceIds).toEqual(['T-1', 'r2'])
    expect(result.clusters[0].quoteIds).toEqual(['r1', 'r2'])
    // 未被 hypothesisOrder 提到的假说按规则序补尾（只重排不增删）
    const ruleIds = brief.analysis.whyHappened.hypotheses.items.map((item) => item.id)
    expect(result.hypothesisOrder[0]).toBe('hyp-journeyL2')
    expect(result.hypothesisOrder).toHaveLength(ruleIds.length)
  })

  it('白名单外 evidenceIds 被过滤；过滤后为空则整体拒绝（防无中生有）', () => {
    const brief = briefFixture()
    const forged = llmOutput({ evidenceIds: ['FAKE-1', 'FAKE-2'] })
    expect(applyInsightResult(forged, brief)).toBeNull()
  })

  it('假说 hypothesisOrder 里的非法 id 被剔除，不进入排序', () => {
    const brief = briefFixture()
    /** @type {any} */
    const result = applyInsightResult(llmOutput({ insight: { ...llmOutput().insight, hypothesisOrder: ['hyp-fake', 'hyp-journeyL2'] } }), brief)
    expect(result.hypothesisOrder).not.toContain('hyp-fake')
    expect(result.hypothesisOrder[0]).toBe('hyp-journeyL2')
  })

  it('簇引用不足 2 条被丢弃；建议 id 未知被忽略；超长文本被钳制', () => {
    const brief = briefFixture()
    const longText = '长'.repeat(200)
    const realRecId = brief.analysis.recommendations[0].id
    const base = llmOutput()
    /** @type {any} */
    const result = applyInsightResult(llmOutput({
      insight: {
        ...base.insight,
        clusters: [{ label: '单条簇', quoteIds: ['r1'] }, { label: '合法簇', quoteIds: ['r1', 'r2'] }],
        recommendations: [{ id: 'rec-unknown', text: 'x' }, { id: realRecId, text: longText }],
      },
    }), brief)
    expect(result.clusters).toHaveLength(1)
    expect(result.clusters[0].label).toBe('合法簇')
    expect(result.recDetails[realRecId].length).toBe(120)
    expect(result.recDetails['rec-unknown']).toBeUndefined()
  })

  it('conclusion 缺失或 insight 非对象 → null（整体回退规则）', () => {
    const brief = briefFixture()
    expect(applyInsightResult({ insight: { conclusion: '' } }, brief)).toBeNull()
    expect(applyInsightResult(null, brief)).toBeNull()
    expect(applyInsightResult({ evidenceIds: ['T-1'] }, brief)).toBeNull()
  })
})

describe('insightifyTopicBriefWithLlm（编排，mock LLM）', () => {
  beforeEach(() => {
    vi.mocked(isLlmAvailable).mockReset()
    vi.mocked(llmChatCompletion).mockReset()
  })

  it('LLM 不可用 → 原样返回，不调用', async () => {
    vi.mocked(isLlmAvailable).mockReturnValue(false)
    const brief = briefFixture()
    const next = await insightifyTopicBriefWithLlm(brief, /** @type {any} */({}))
    expect(next).toBe(brief)
    expect(llmChatCompletion).not.toHaveBeenCalled()
  })

  it('LLM 合法输出 → analysis.insight 落装且 P 级/行动字段保持规则产出', async () => {
    vi.mocked(isLlmAvailable).mockReturnValue(true)
    vi.mocked(llmChatCompletion).mockResolvedValue({
      choices: [{ message: { content: JSON.stringify(llmOutput()) } }],
    })
    const brief = briefFixture()
    const next = await insightifyTopicBriefWithLlm(brief, /** @type {any} */({}))
    expect(next.analysis.insight).toBeTruthy()
    expect(next.llmApplied).toBe(true)
    // 数字/P级/角色由规则锁定，LLM 产物不覆盖
    expect(next.decision.urgency.level).toBe('P1')
    expect(next.decision.action.owner).toBe('产品')
  })

  it('LLM 输出非法（无合法引用）→ 原样返回规则形态', async () => {
    vi.mocked(isLlmAvailable).mockReturnValue(true)
    vi.mocked(llmChatCompletion).mockResolvedValue({
      choices: [{ message: { content: JSON.stringify(llmOutput({ evidenceIds: ['FAKE'] })) } }],
    })
    const brief = briefFixture()
    const next = await insightifyTopicBriefWithLlm(brief, /** @type {any} */({}))
    expect(next).toBe(brief)
    expect(next.analysis.insight).toBeUndefined()
  })

  it('LLM 抛错 → 异常向上抛出由 generateReport 捕获回退', async () => {
    vi.mocked(isLlmAvailable).mockReturnValue(true)
    vi.mocked(llmChatCompletion).mockRejectedValue(new Error('network'))
    const brief = briefFixture()
    await expect(insightifyTopicBriefWithLlm(brief, /** @type {any} */({}))).rejects.toThrow('network')
  })
})
