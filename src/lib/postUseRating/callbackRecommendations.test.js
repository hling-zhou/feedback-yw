import { describe, expect, it } from 'vitest'
import {
  buildPostUseCallbackNonTenRecords,
  buildPostUseCallbackRecommendations,
} from './callbackRecommendations.js'

// 清单构建函数（buildPostUseCallbackRecommendations / buildPostUseCallbackNonTenRecords）的断言真源。
// 2026-12-19 实施计划 C6 新建：此前清单断言全部挂在 storyModel.test.js（经故事模型间接调用），
// 随 C8 故事模型清理迁到本文件。用例编号对应设计文档 §6.1。

const PRODUCT = '弹性公网IP'

/**
 * 构造一条用后即评记录（默认官网评分类、低分、无负面表述）。
 * @param {string} id
 * @param {Record<string, unknown>} [over]
 */
function rec(id, over = {}) {
  return {
    id,
    dataSourceType: 'post_use_rating',
    channel: 'console',
    productName: PRODUCT,
    customerName: '测试客户甲',
    customerCode: 'C001',
    ratingScore: 6,
    importMonth: '2026-06',
    createdAt: '2026-06-10 10:00:00',
    ...over,
  }
}

const build = (records, keyCustomers = []) =>
  buildPostUseCallbackRecommendations(records, keyCustomers, { productNames: [PRODUCT] })

describe('callbackRecommendations · 短信条目（设计 D7 / D34）', () => {
  it('① 短信 <7 分入选：不看重点客户和次数', () => {
    const items = build([rec('s1', { channel: 'sms', ratingScore: 4, scene: '移动云产品使用场景' })])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ channel: 'sms', lowScoreLt7Count: 1 })
  })

  it('② 短信任意分数且负面表述入选', () => {
    const items = build([rec('s1', { channel: 'sms', ratingScore: 10, feedbackReasonTexts: ['不太满意'] })])
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ channel: 'sms', isNegativeFeedback: true, lowScoreLt7Count: 0 })
  })

  it('③ 高频低分标记按客户 × 月份跨渠道合计：官网 1 次 + 短信 1 次 → 两条都带「高频低分客户」', () => {
    const items = build([
      rec('q1', { channel: 'console', ratingScore: 6 }),
      rec('s1', { channel: 'sms', ratingScore: 5, scene: '移动云产品使用场景' }),
    ])
    expect(items).toHaveLength(2)
    for (const item of items) {
      expect(item.isHighFrequency).toBe(true)
      expect(item.triggerType).toContain('高频低分客户')
    }
  })

  it('④ 短信分数分布键为「短信·场景」/「短信渠道」（同月两条低分触发高频，使当前入选规则下条目成立）', () => {
    const withScene = build([
      rec('s1', { channel: 'sms', ratingScore: 4, scene: '移动云产品使用场景' }),
      rec('s2', { channel: 'sms', ratingScore: 4, scene: '移动云产品使用场景' }),
    ])
    expect(withScene[0].scoreBreakdown).toBe('短信·移动云产品使用场景*4分*2次')
    const noScene = build([
      rec('s1', { channel: 'sms', ratingScore: 4, scene: '' }),
      rec('s2', { channel: 'sms', ratingScore: 4, scene: '' }),
    ])
    // 注：设计文档 §6.1 ④ 写作「短信」，现行代码（surveyNameForBreakdown）输出「短信渠道」；以代码为准，分歧已上报
    expect(noScene[0].scoreBreakdown).toBe('短信渠道*4分*2次')
  })

  it('⑤ 短信条目独立：同客户同产品同月是两条条目，键前缀分别为 q: / s:，各自只含本渠道记录', () => {
    const items = build([
      rec('q1', { channel: 'console', ratingScore: 6 }),
      rec('s1', { channel: 'sms', ratingScore: 5, scene: '移动云产品使用场景' }),
    ])
    expect(items).toHaveLength(2)
    const consoleItem = items.find((item) => item.channel === 'console')
    const smsItem = items.find((item) => item.channel === 'sms')
    expect(consoleItem.itemKey.startsWith('q:')).toBe(true)
    expect(consoleItem.evidenceRecordIds).toEqual(['q1'])
    expect(smsItem.itemKey.startsWith('s:')).toBe(true)
    expect(smsItem.channel).toBe('sms')
    expect(smsItem.evidenceRecordIds).toEqual(['s1'])
    // 短信键把前缀换成 q: 后与官网键相同——发送/存档合并依赖这一点
    expect(`q:${smsItem.itemKey.slice(2)}`).toBe(consoleItem.itemKey)
  })

  it('⑤ 短信记录的客户名称或产品名称为空或占位词时不入选', () => {
    expect(build([rec('s1', { channel: 'sms', ratingScore: 4, customerName: '' })])).toEqual([])
    expect(build([rec('s2', { channel: 'sms', ratingScore: 4, customerName: '无' })])).toEqual([])
    expect(build([rec('s3', { channel: 'sms', ratingScore: 4, productName: '', product: '' })])).toEqual([])
    // 占位短信不进入低分计数：不把同客户同月的官网单次低分抬成「高频」
    const onlyConsole = build([
      rec('q1', { channel: 'console', ratingScore: 6 }),
      rec('s4', { channel: 'sms', ratingScore: 4, customerName: '无' }),
    ])
    expect(onlyConsole).toHaveLength(1)
    expect(onlyConsole[0].isHighFrequency).toBe(false)
  })
})

describe('callbackRecommendations · 投诉回访条目', () => {
  it('⑥ 投诉回访条目带 followUpTicketId', () => {
    const items = buildPostUseCallbackNonTenRecords(
      [rec('c1', { channel: 'callback', ratingScore: 5, originalTicketId: 'T2026001', followUpTicketId: 'F2026001' })],
      { productNames: [PRODUCT] },
    )
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ itemKey: 'c:T2026001', followUpTicketId: 'F2026001' })
  })
})

describe('callbackRecommendations · 入选规则（D34，C1 落地后生效）', () => {
  it('⑦ 官网 <7 分、非重点客户、单月仅 1 次、无负面表述 → 入选，「建议触发类型」为空', () => {
    const items = build([rec('q1', { ratingScore: 6 })])
    expect(items).toHaveLength(1)
    expect(items[0].triggerType).toBe('')
  })

  it('⑦ 同客户同月第 2 条低分 → 条目的「建议触发类型」带「高频低分客户」', () => {
    // 两条记录填答时间不同（同一次反馈的官网行/选项行填答时间相同，会被 D32 合并）
    const items = build([
      rec('q1', { ratingScore: 6, createdAt: '2026-06-10 10:00:00' }),
      rec('q2', { ratingScore: 5, createdAt: '2026-06-20 10:00:00' }),
    ])
    expect(items).toHaveLength(1)
    expect(items[0].triggerType).toContain('高频低分客户')
    expect(items[0].lowScoreLt7Count).toBe(2)
  })

  it('D32 合并：成对的官网行与选项行只判定、计数一次；evidenceRecordIds 含两条原始记录 id', () => {
    const pair = [
      rec('q1', { channel: 'console', ratingScore: 6, createdAt: '2026-06-10 10:00:00' }),
      rec('o1', { channel: 'option', ratingScore: 6, createdAt: '2026-06-10 10:00:00' }),
    ]
    // 只有这一对反馈 → 低分 1 次，不是 2 次，因此不带「高频低分客户」
    const items = build(pair)
    expect(items).toHaveLength(1)
    expect(items[0].lowScoreLt7Count).toBe(1)
    expect(items[0].isHighFrequency).toBe(false)
    expect(items[0].evidenceRecordIds).toEqual(['q1', 'o1'])
    expect(items[0].channels).toEqual(['官网评分类', '选项类'])
  })

  it('⑦ 重点客户 <7 分 → 入选并带「重点客户」标记', () => {
    const items = build([rec('q1', { ratingScore: 6 })], ['测试客户甲'])
    expect(items).toHaveLength(1)
    expect(items[0].triggerType).toContain('重点客户')
    expect(items[0].isKeyCustomer).toBe(true)
  })

  it('⑦ ≥7 分且无负面表述 → 不入选', () => {
    expect(build([rec('q1', { ratingScore: 7 })])).toEqual([])
    expect(build([rec('q1', { ratingScore: 10 })])).toEqual([])
  })
})

describe('callbackRecommendations · 清单按月分行（D27 / D28，C3 / C4 落地后生效）', () => {
  it('⑧ 同一客户同一产品两个月各有入选记录 → 两行、两个单月键、每行 importMonths 只有一个元素', () => {
    const items = build([
      rec('q1', { ratingScore: 6, importMonth: '2026-06', createdAt: '2026-06-10 10:00:00' }),
      rec('q2', { ratingScore: 5, importMonth: '2026-07', createdAt: '2026-07-12 09:00:00' }),
    ])
    expect(items).toHaveLength(2)
    expect(items.map((item) => item.itemKey).sort()).toEqual([
      'q:C001:弹性公网IP:2026-06',
      'q:C001:弹性公网IP:2026-07',
    ])
    for (const item of items) expect(item.importMonths).toHaveLength(1)
  })

  it('⑧ 各行的客户反馈只含当月内容（D28）', () => {
    const items = build([
      rec('q1', { ratingScore: 6, importMonth: '2026-06', commentText: '六月的意见' }),
      rec('q2', { ratingScore: 5, importMonth: '2026-07', commentText: '七月的意见' }),
    ])
    const june = items.find((item) => item.itemKey.endsWith(':2026-06'))
    const july = items.find((item) => item.itemKey.endsWith(':2026-07'))
    expect(june.quotes).toEqual(['六月的意见'])
    expect(july.quotes).toEqual(['七月的意见'])
  })
})

describe('callbackRecommendations · 「建议理由」文案（D34，C5b 落地后生效）', () => {
  it('⑩ 低分 1 次入选的行：不含「2次及以上」；高频行：句末有「同一客户单月低分记录达到2次及以上」', () => {
    const single = build([rec('q1', { ratingScore: 6 })])
    expect(single[0].recommendedReason).not.toContain('2次及以上')

    const frequent = build([
      rec('q1', { ratingScore: 6, createdAt: '2026-06-10 10:00:00' }),
      rec('q2', { ratingScore: 5, createdAt: '2026-06-20 10:00:00' }),
    ])
    expect(frequent[0].recommendedReason).toContain('同一客户单月低分记录达到2次及以上')
  })
})
