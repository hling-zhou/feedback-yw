import { describe, expect, it } from 'vitest'
import { buildRecommendationsData } from './recommendations.js'

const topic = { type: 'product_issue', product: '弹性公网IP', problemKey: '带宽限速' }
const cause = {
  llm: null,
  hypotheses: [
    {
      id: 'hyp-1', key: '带宽限速', count: 6, statement: '带宽限速 相关记录 6 条',
      supportRecordIds: ['1', '2', '3'], quoteIds: [],
      sceneCounts: {}, journeyCounts: {},
    },
  ],
  problemRows: [], sceneRows: [], journeyRows: [],
}

describe('buildRecommendationsData', () => {
  it('同产品开放举措 → 先跟进建议置顶（避免重复立项）', () => {
    const actionItems = [
      { id: 'a-1', status: 'in_progress', productKey: 'eip', productName: '弹性公网IP', title: '带宽策略优化', problemKey: '带宽限速' },
      { id: 'a-2', status: 'done', productName: '弹性公网IP', title: '已完成的举措' },
      { id: 'a-3', status: 'in_progress', productName: '云硬盘', title: '其他产品举措' },
    ]
    const recs = buildRecommendationsData({ topic, cause, actionItems })
    expect(recs.items[0].id).toBe('rec-follow')
    expect(recs.items[0].why).toContain('1 项开放举措')
    expect(recs.items[0].text).toContain('带宽策略优化')
    // 假说验证建议随后（12-07 起聚合为一行，不再逐假说复读）
    expect(recs.items[1].id).toBe('rec-verify-hypotheses')
    expect(recs.items[1].sourceIds.slice(0, 3)).toEqual(['1', '2', '3'])
  })

  it('LLM 排序假说优先于规则假说（llmApplied 时消费 deep 层）', () => {
    const llmCause = {
      ...cause,
      llm: {
        title: 't', headline: 'h', evidenceIds: ['q1'], llmApplied: true,
        hypotheses: [
          { id: 'hyp-9', key: '带宽策略', count: 2, statement: 'LLM 改写后的假说', supportRecordIds: ['7', '8'], quoteIds: [] },
        ],
      },
    }
    const recs = buildRecommendationsData({ topic, cause: llmCause, actionItems: [] })
    // 12-07 起聚合为一行；llmApplied 时消费 deep 层假说的佐证 id
    expect(recs.items[0].id).toBe('rec-verify-hypotheses')
    expect(recs.items[0].sourceIds).toEqual(['7', '8'])
    expect(recs.llmApplied).toBe(true)
  })

  it('无假说无举措 → 如实「样本不足」（不造假）', () => {
    const emptyCause = { llm: null, hypotheses: [], rootCauseLeads: [] }
    const recs = buildRecommendationsData({ topic, cause: emptyCause, actionItems: [] })
    expect(recs.items).toHaveLength(1)
    expect(recs.items[0].id).toBe('rec-insufficient')
    expect(recs.items[0].text).toContain('不基于当前样本给行动建议')
  })

  it('假说无佐证记录 → 不生成验证建议（防止无锚建议）', () => {
    const noSupportCause = { llm: null, hypotheses: [{ id: 'hyp-1', key: 'x', statement: 's', supportRecordIds: [] }] }
    const recs = buildRecommendationsData({ topic, cause: noSupportCause, actionItems: [] })
    expect(recs.items[0].id).toBe('rec-insufficient')
  })

  it('建议上限 4 条（防长尾）', () => {
    const manyCause = {
      llm: null,
      hypotheses: [1, 2, 3, 4, 5, 6].map((i) => ({
        id: `hyp-${i}`, key: `k${i}`, statement: `s${i}`, supportRecordIds: [`${i}`],
      })),
    }
    const recs = buildRecommendationsData({ topic, cause: manyCause, actionItems: [] })
    expect(recs.items.length).toBeLessThanOrEqual(4)
  })
})

describe('12-07 ④章拍板：假说不复读 + LLM 开放建议', () => {
  const baseCause = {
    llm: null,
    hypotheses: [
      { id: 'hyp-1', key: '带宽限速', count: 6, statement: '带宽限速 相关记录 6 条', supportRecordIds: ['1', '2', '3'] },
      { id: 'hyp-2', key: '开通失败', count: 2, statement: '开通失败 相关记录 2 条', supportRecordIds: ['7'] },
    ],
  }

  it('假说不逐条复读：聚合为一行「按优先级验证机制假说」，依据入口保留', () => {
    const recs = buildRecommendationsData({ topic, cause: baseCause, actionItems: [] })
    const verifyItems = recs.items.filter((item) => item.type === 'investigate')
    // 多假说聚合为一行，不再每假说一行
    expect(verifyItems).toHaveLength(1)
    expect(verifyItems[0].id).toBe('rec-verify-hypotheses')
    // 依据入口保留：聚合行 sourceIds = 全部假说佐证并集（截前 4）
    expect(verifyItems[0].sourceIds.slice(0, 3)).toEqual(['1', '2', '3'])
    // 不复述假说文本（③章单源展示）
    expect(verifyItems[0].text).not.toContain('带宽限速 相关记录 6 条')
    expect(verifyItems[0].why).not.toContain('带宽限速 相关记录 6 条')
  })

  it('LLM 深读产 openRecommendations → 逐条落 AI 建议行（isAiSuggested 透传）', () => {
    const llmCause = {
      ...baseCause,
      llm: {
        title: 't', headline: 'h', evidenceIds: ['q1'], llmApplied: true,
        hypotheses: [],
        openRecommendations: [
          { text: '对配额类工单增加审批进度自动通知', evidenceIds: ['q1', 'q2'] },
          { text: '第二条 AI 建议', evidenceIds: ['q3'] },
        ],
      },
    }
    const recs = buildRecommendationsData({ topic, cause: llmCause, actionItems: [] })
    const aiItems = recs.items.filter((item) => item.type === 'ai_recommend')
    expect(aiItems).toHaveLength(2)
    expect(aiItems[0].text).toContain('审批进度自动通知')
    expect(aiItems[0].isAiSuggested).toBe(true)
    expect(aiItems[0].sourceIds).toEqual(['q1', 'q2'])
    // AI 建议排在规则层建议之后
    expect(recs.items[recs.items.length - 1].type).toBe('ai_recommend')
  })

  it('无 LLM 建议时行为不变：仅规则层（回归）', () => {
    const recs = buildRecommendationsData({ topic, cause: baseCause, actionItems: [] })
    expect(recs.items.some((item) => item.type === 'ai_recommend')).toBe(false)
  })

  it('既有用例同步：rec-verify-hyp-1 单条 id 消失，改为聚合行（旧断言更新）', () => {
    // 旧断言 rec-verify-hyp-1 已聚合 → 这里显式断言新形态取代旧「每假说一行」
    const recs = buildRecommendationsData({ topic, cause: baseCause, actionItems: [] })
    expect(recs.items.some((item) => item.id.startsWith('rec-verify-hyp-'))).toBe(false)
  })
})
