import { describe, expect, it } from 'vitest'
import { applyLlmRecommendResult, killedCardsAudit } from './llmRecommend.js'
import { recommendTopics } from './recommendTopics.js'

function ticket(overrides = {}) {
  return {
    id: 'r1',
    ticketId: 'T-1',
    dataSourceType: 'complaint_ticket',
    product: '弹性公网IP',
    problemType: '带宽限速',
    painPoint: '带宽经常被限速',
    importMonth: '2026-08',
    sourceColumns: { 集团名称: '甲公司', 集团客户编码: 'C001' },
    ...overrides,
  }
}

describe('llmRecommend', () => {
  it('ignores invented ids and recomputes merged stats from candidates', () => {
    const candidates = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket(),
        ticket({ id: 'r2', ticketId: 'T-2', product: '云主机', problemType: '带宽限速' }),
        ticket({ id: 'r3', ticketId: 'T-3', product: '云主机', problemType: '带宽限速' }),
      ],
    })
    const productCard = candidates.find((card) => card.type === 'product_issue')
    const commonCard = candidates.find((card) => card.type === 'common_issue')
    expect(productCard && commonCard).toBeTruthy()

    const result = applyLlmRecommendResult(candidates, {
      cards: [
        {
          id: 'invented-topic',
          intro: '应被丢弃',
          whyNow: '应被丢弃',
        },
        {
          id: commonCard.id,
          mergeIds: [productCard.id],
          intro: '合并后的简介',
          whyNow: '合并后的理由',
        },
      ],
    })

    expect(result).toHaveLength(1)
    expect(result[0].id).toBe(commonCard.id)
    expect(result[0].intro).toBe('合并后的简介')
    expect(result[0].whyNow).toBe('合并后的理由')
    expect(result[0].sampleSize).toBeGreaterThanOrEqual(3)
    expect(result[0].llmPolished).toBe(true)
    expect(result[0].mergeIds).toContain(productCard.id)
  })

  it('falls back to rule top cards when LLM returns nothing usable', () => {
    const candidates = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket(),
        ticket({ id: 'r2', product: '云主机', problemType: '带宽限速' }),
      ],
    })
    const result = applyLlmRecommendResult(candidates, { cards: [{ id: 'nope' }] })
    expect(result.map((card) => card.id)).toEqual(candidates.slice(0, 20).map((card) => card.id))
  })

  it('阶段 D：killedIds 杀死死专题——被杀卡移出推荐，审计落 id+理由', () => {
    const candidates = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket(),
        ticket({ id: 'r2', ticketId: 'T-2', product: '云主机', problemType: '带宽限速' }),
        ticket({ id: 'r3', ticketId: 'T-3', product: '云主机', problemType: '带宽限速' }),
      ],
    })
    const productCard = candidates.find((card) => card.type === 'product_issue')
    const commonCard = candidates.find((card) => card.type === 'common_issue')
    const parsed = {
      cards: [{ id: commonCard.id, intro: '保留卡', whyNow: '理由' }],
      killedIds: [
        { id: productCard.id, reason: '引语显示多为正常业务操作，无投诉实质' },
        { id: 'invented-id', reason: '非法 id 应被过滤' },
      ],
    }
    const result = applyLlmRecommendResult(candidates, parsed)
    // 被杀卡不在推荐列表
    expect(result.some((card) => card.id === productCard.id)).toBe(false)
    expect(result[0].id).toBe(commonCard.id)

    // 审计：合法被杀 id 落 id+title+reason；非法 id 不落
    const audit = killedCardsAudit(candidates, parsed)
    expect(audit).toHaveLength(1)
    expect(audit[0].id).toBe(productCard.id)
    expect(audit[0].reason).toContain('无投诉实质')
    expect(audit[0].title).toBe(productCard.title)
  })

  it('阶段 D：title 改写（定题命名）——「共性问题 · X」标签直拼 → 人话标题', () => {
    const candidates = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket(),
        ticket({ id: 'r2', ticketId: 'T-2', product: '云主机', problemType: '带宽限速' }),
        ticket({ id: 'r3', ticketId: 'T-3', product: '云主机', problemType: '带宽限速' }),
      ],
    })
    const commonCard = candidates.find((card) => card.type === 'common_issue')
    const result = applyLlmRecommendResult(candidates, {
      cards: [{ id: commonCard.id, title: '多产品带宽限速问题', intro: '简介', whyNow: '理由' }],
    })
    expect(result[0].title).toBe('多产品带宽限速问题')
    expect(result[0].titlePolishedByLlm).toBe(true)
  })

  it('阶段 D 兜底：LLM 全杀清场 → 规则序保底（杀死是收缩不是清空）', () => {
    const candidates = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket(),
        ticket({ id: 'r2', product: '云主机', problemType: '带宽限速' }),
      ],
    })
    const result = applyLlmRecommendResult(candidates, {
      cards: [],
      killedIds: candidates.map((card) => ({ id: card.id, reason: '全杀' })),
    })
    expect(result.length).toBeGreaterThan(0)
    expect(result[0].id).toBe(candidates[0].id)
  })
})
