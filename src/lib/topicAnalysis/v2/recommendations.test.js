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
    // 假说验证建议随后
    expect(recs.items[1].id).toBe('rec-verify-hyp-1')
    expect(recs.items[1].sourceIds).toEqual(['1', '2', '3'])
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
    expect(recs.items[0].id).toBe('rec-verify-hyp-9')
    expect(recs.items[0].why).toBe('LLM 改写后的假说')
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
