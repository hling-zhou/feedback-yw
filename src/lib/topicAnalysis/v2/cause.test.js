import { describe, expect, it } from 'vitest'
import { buildCauseData, buildRuleHypotheses } from './cause.js'
import { collectVoiceEvidence } from './collectEvidence.js'

/** 测试专题：弹性公网IP 带宽限速（与 conclusion.test 同族 fixture） */
const topic = { type: 'product_issue', product: '弹性公网IP', problemKey: '带宽限速' }

/**
 * @param {string} id
 * @param {object} [extras]
 */
function makeRecord(id, extras = {}) {
  return {
    id,
    product: '弹性公网IP',
    problemType: '带宽限速',
    painPoint: '申请 500M 带宽被限速，业务受影响',
    requestScene: '带宽调整',
    journeyL1: '使用中',
    journeyL2: '带宽变更',
    sentiment: 'negative',
    ratingScore: 1,
    importMonth: '2026-08',
    customerRequest: '希望解除限速',
    ...extras,
  }
}

describe('buildRuleHypotheses', () => {
  it('假说锚定 problem 维度 top3 + 佐证记录 id', () => {
    const records = [
      makeRecord('1', { problemType: '带宽限速' }),
      makeRecord('2', { problemType: '带宽限速' }),
      makeRecord('3', { problemType: '带宽限速' }),
      makeRecord('4', { problemType: '开通失败' }),
    ]
    const voice = collectVoiceEvidence({ topic, records })
    const matched = records.filter((record) => voice.matchedRecordIds.includes(String(record.id)))
    const result = buildRuleHypotheses(matched, voice)
    expect(result.hypotheses[0].key).toBe('带宽限速')
    expect(result.hypotheses[0].count).toBe(3)
    expect(result.hypotheses[0].supportRecordIds).toHaveLength(3)
    expect(result.hypotheses[0].id).toBe('hyp-1')
    // scene/journey 交叉佐证
    expect(result.hypotheses[0].sceneCounts['带宽调整']).toBe(3)
    expect(result.hypotheses[0].journeyCounts['带宽变更']).toBe(3)
  })

  it('problemType 全空 → 假说如实为空（口径②不冒充）', () => {
    const records = [
      makeRecord('1', { problemType: '', painPoint: '带宽不够用' }),
      makeRecord('2', { problemType: '', painPoint: '带宽不够用' }),
    ]
    const voice = collectVoiceEvidence({ topic, records })
    const matched = records.filter((record) => voice.matchedRecordIds.includes(String(record.id)))
    const result = buildRuleHypotheses(matched, voice)
    expect(result.hypotheses).toEqual([])
    // scene/journey 维度仍如实分布
    expect(result.sceneRows.length).toBeGreaterThan(0)
  })

  it('quoteIds 只收 voice.quotes 里的 id（白名单锚定底座）', () => {
    const records = [makeRecord('1'), makeRecord('2')]
    const voice = collectVoiceEvidence({ topic, records })
    const matched = records.filter((record) => voice.matchedRecordIds.includes(String(record.id)))
    const result = buildRuleHypotheses(matched, voice)
    const quoteIdSet = new Set((voice.quotes || []).map((q) => String(q.id)))
    for (const hyp of result.hypotheses) {
      for (const qid of hyp.quoteIds) {
        expect(quoteIdSet.has(qid)).toBe(true)
      }
    }
  })
})

describe('buildCauseData', () => {
  it('装配链：rootCauseLeads 传导 + llm 初始为 null（未深读如实）', () => {
    const records = [
      makeRecord('1', { rootCauseReview: '工单未定位到根因，但涉及带宽策略配置' }),
    ]
    const voice = collectVoiceEvidence({ topic, records })
    const cause = buildCauseData({ voice, records })
    expect(cause.llm).toBe(null)
    expect(cause.rootCauseLeads.length).toBe(1)
    expect(cause.rootCauseLeads[0].name).toContain('带宽策略配置')
    // 占位前缀已剥离（口径①）
    expect(cause.rootCauseLeads[0].name).not.toContain('工单未定位到')
  })

  it('matched 以外的记录不进假说（voice.matchedRecordIds 边界）', () => {
    const matchedRecords = [makeRecord('1', { problemType: '带宽限速' })]
    const allRecords = [...matchedRecords, makeRecord('999', { product: '云硬盘', problemType: '无关问题' })]
    const voice = collectVoiceEvidence({ topic, records: matchedRecords })
    const cause = buildCauseData({ voice, records: allRecords })
    expect(cause.hypotheses.every((h) => h.supportRecordIds.every((rid) => rid !== '999'))).toBe(true)
  })
})
