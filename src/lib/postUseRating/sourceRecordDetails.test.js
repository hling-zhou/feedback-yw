import { describe, expect, it } from 'vitest'
import { buildSourceRecordGroups } from './sourceRecordDetails.js'

/**
 * 最小原始记录工厂（字段名对齐 buildRecords.js 的落库形态）。
 * @param {string} id
 * @param {Record<string, unknown>} [overrides]
 */
function rec(id, overrides = {}) {
  return {
    id,
    dataSourceType: 'post_use_rating',
    importMonth: '2026-10',
    product: '弹性公网IP',
    productName: '弹性公网IP',
    sourceProductName: '弹性公网IP',
    customerName: '客户甲',
    customerCode: 'C001',
    createdAt: '2026-10-08 10:00:00',
    channel: 'console',
    rawText: '不应出现在结果里的大字段',
    ...overrides,
  }
}

describe('buildSourceRecordGroups（设计 §3.2/§3.3 来源分组，批次 E2）', () => {
  it('① 按 id 取到的记录按来源分成三组，每组只含展示字段', () => {
    const groups = buildSourceRecordGroups(
      ['c1', 'cb1', 's1'],
      [
        rec('c1', { channel: 'console', surveyName: '控制台评分', feedbackReasonTexts: ['不稳定'] }),
        rec('cb1', { channel: 'callback', followUpTicketId: 'FH001', originalTicketId: 'GD001', lowScoreReason: '工单处理慢' }),
        rec('s1', { channel: 'sms', scene: '使用', feedbackReasonTexts: ['太贵'] }),
      ],
    )
    expect(groups.map((g) => g.sourceType)).toEqual(['questionnaire', 'callback', 'sms'])
    const web = groups[0].records[0]
    expect(web).toMatchObject({ id: 'c1', sourceRecordIds: ['c1'], channel: 'console', surveyName: '控制台评分', feedbackReasons: ['不稳定'] })
    expect(groups[1].records[0]).toMatchObject({ channel: 'callback', followUpTicketId: 'FH001', originalTicketId: 'GD001', lowScoreReason: '工单处理慢' })
    expect(groups[2].records[0]).toMatchObject({ channel: 'sms', scene: '使用', feedbackReasons: ['太贵'] })
    // 不带 rawText 等大字段
    expect(JSON.stringify(groups)).not.toContain('不应出现在结果里的大字段')
    expect(web).not.toHaveProperty('rawText')
    expect(web).not.toHaveProperty('customerName')
  })

  it('② 某来源无记录时不出组；id 不存在时该 id 不出现', () => {
    const groups = buildSourceRecordGroups(
      ['c1', 'missing-id', 's1'],
      [rec('c1'), rec('cb-not-requested', { channel: 'callback' })],
    )
    expect(groups.map((g) => g.sourceType)).toEqual(['questionnaire'])
    expect(groups[0].records.map((r) => r.id)).toEqual(['c1'])
    // 不在 recordIds 内的记录即使传进来也不输出
    expect(JSON.stringify(groups)).not.toContain('cb-not-requested')
  })

  it('③ recordIds 为空时返回空分组（null / undefined 同样安全）', () => {
    expect(buildSourceRecordGroups([], [rec('c1')])).toEqual([])
    expect(buildSourceRecordGroups(undefined, undefined)).toEqual([])
    expect(buildSourceRecordGroups(['', '  '], [rec('c1')])).toEqual([])
  })

  it('④ 每条记录带「产品规格」：取 sourceProductName，为空时取产品名称', () => {
    const groups = buildSourceRecordGroups(
      ['eip-shared', 'eip-plain'],
      [
        rec('eip-shared', { sourceProductName: '共享带宽', createdAt: '2026-10-08 10:00:00' }),
        rec('eip-plain', { sourceProductName: '', createdAt: '2026-10-09 10:00:00' }),
      ],
    )
    expect(groups[0].records.map((r) => r.sourceProductName)).toEqual(['共享带宽', '弹性公网IP'])
  })

  it('⑤ 投诉回访分组带 followUpTicketId、originalTicketId、lowScoreReason', () => {
    const groups = buildSourceRecordGroups(
      ['cb1'],
      [rec('cb1', { channel: 'callback', followUpTicketId: 'FH20261001', originalTicketId: 'GD9527', lowScoreReason: '响应不及时' })],
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].sourceType).toBe('callback')
    expect(groups[0].records[0]).toMatchObject({
      followUpTicketId: 'FH20261001',
      originalTicketId: 'GD9527',
      lowScoreReason: '响应不及时',
    })
  })

  it('⑥ 官网行和选项行合并（D32）：成对输出 1 行、场景「使用、退订」、保留两条 id', () => {
    const groups = buildSourceRecordGroups(
      ['web-1', 'opt-1'],
      [
        rec('web-1', { channel: 'console', surveyName: '控制台体验问卷', feedbackReasonTexts: ['页面卡顿'], commentText: '偶尔要点两次', ratingScore: 3 }),
        rec('opt-1', { channel: 'option', surveyName: '', feedbackReasonTexts: [], commentText: '', createdAt: '2026-10-08 10:00:00' }),
      ],
    )
    expect(groups).toHaveLength(1)
    expect(groups[0].records).toHaveLength(1)
    const row = groups[0].records[0]
    expect(row.sourceRecordIds).toEqual(['web-1', 'opt-1'])
    expect(row.id).toBe('web-1')
    // 分数、反馈原因、问卷名取官网行
    expect(row.surveyName).toBe('控制台体验问卷')
    expect(row.feedbackReasons).toEqual(['页面卡顿'])
    expect(row.scene).toBe('使用、退订')
  })

  it('⑥ 补：只有官网行或只有选项行的反馈各输出 1 行，不互相合并', () => {
    const groups = buildSourceRecordGroups(
      ['w', 'o'],
      [
        rec('w', { channel: 'console', createdAt: '2026-10-08 10:00:00' }),
        rec('o', { channel: 'option', createdAt: '2026-10-09 10:00:00' }),
      ],
    )
    expect(groups[0].records.map((r) => [r.id, r.channel])).toEqual([['w', 'console'], ['o', 'option']])
  })

  it('⑥ 补：同一秒不同客户或不同产品的反馈不合并，分别输出', () => {
    const sameSecond = '2026-10-08 10:00:00'
    const groups = buildSourceRecordGroups(
      ['a', 'b', 'c'],
      [
        rec('a', { channel: 'console', customerName: '客户甲', customerCode: 'C001', createdAt: sameSecond }),
        rec('b', { channel: 'console', customerName: '客户乙', customerCode: 'C002', createdAt: sameSecond }),
        rec('c', { channel: 'console', customerName: '客户甲', customerCode: 'C001', productName: '云监控', product: '云监控', createdAt: sameSecond }),
      ],
    )
    expect(groups[0].records.map((r) => r.id).sort()).toEqual(['a', 'b', 'c'])
    expect(groups[0].records).toHaveLength(3)
  })
})
