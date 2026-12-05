import { describe, expect, it } from 'vitest'
import {
  countTopicRecommendExclusions,
  filterRecordsForTopicRecommend,
  keepRecordForTopicRecommend,
  postUseHasNegativeFeedback,
} from './recommendScope.js'
import { buildTracedCustomerIndex } from './tracedCustomers.js'

function postUse(overrides = {}) {
  return {
    id: 'p1',
    dataSourceType: 'post_use_rating',
    product: '弹性公网IP',
    productName: '弹性公网IP',
    ratingScore: 10,
    channel: 'console',
    ...overrides,
  }
}

/** 溯源索引 fixture：省代表回访（code 命中）+ 溯源行（name+product 命中）各一 */
function tracedIndex() {
  return buildTracedCustomerIndex([
    { customerName: '回访客户甲', customerCode: 'C-001', productName: '弹性公网IP' },
    { customerName: '溯源客户乙', customerCode: '', productName: '共享带宽' },
  ])
}

/** @typedef {{ id?: string, dataSourceType?: string, product?: string, productName?: string, ratingScore?: number, channel?: string, commentText?: string, feedbackReasonTexts?: string[], customerName?: string, customerCode?: string }} PostUseFixture */

/** @param {Record<string, unknown>[]} rows */
function mapIds(rows) {
  return rows.map((row) => String(row.id || ''))
}

describe('topic recommend post-use scope', () => {
  it('drops 10-score post-use with no text or only praise（callback 渠道）', () => {
    expect(keepRecordForTopicRecommend(postUse({ channel: 'callback' }))).toBe(false)
    expect(keepRecordForTopicRecommend(postUse({ channel: 'callback', commentText: '用着很稳定' }))).toBe(false)
    expect(keepRecordForTopicRecommend(postUse({
      channel: 'callback',
      feedbackReasonTexts: ['无/不涉及'],
      commentText: '',
    }))).toBe(false)
    expect(postUseHasNegativeFeedback(postUse({ commentText: '用着很稳定' }))).toBe(false)
  })

  it('keeps 10-score callback post-use with negative free text（callback 引语单源只读 commentText，不读原因列表）', () => {
    // callback 渠道客户引语单源（customerQuotes.collectCustomerQuoteSourceValues）：
    // 只用 commentText/回访意见，不读 feedbackReasonTexts——原因列表不构成 callback 的负面证据
    expect(keepRecordForTopicRecommend(postUse({
      channel: 'callback',
      feedbackReasonTexts: ['功能有缺失'],
    }))).toBe(false)
    expect(keepRecordForTopicRecommend(postUse({
      channel: 'callback',
      commentText: '给了满分但还是太卡了',
    }))).toBe(true)
    // sms 未传索引（报告链口径）→ 不排噪，仅满分过滤
    expect(keepRecordForTopicRecommend(postUse({
      channel: 'sms',
      commentText: '给了满分但还是太卡了',
    }))).toBe(true)
    // 同记录命中溯源索引（name+product 联合）→ 保留
    expect(keepRecordForTopicRecommend(postUse({
      channel: 'sms',
      customerName: '溯源客户乙',
      productName: '共享带宽',
      product: '共享带宽',
      commentText: '给了满分但还是太卡了',
    }), tracedIndex())).toBe(true)
  })

  it('①-B 渠道排噪：console/option 未命中溯源索引剔除，命中 code 或 name+product 保留', () => {
    const index = tracedIndex()
    // console 未命中 → 剔除（12-06 拍板①-B，推荐链恒传索引对象）
    expect(keepRecordForTopicRecommend(postUse({ ratingScore: 8 }), index)).toBe(false)
    expect(keepRecordForTopicRecommend(postUse({ ratingScore: 8 }), buildTracedCustomerIndex([]))).toBe(false)
    // 报告链未传索引 → 不排噪（12-04 旧口径，专题报告呈现完整反馈面貌）
    expect(keepRecordForTopicRecommend(postUse({ ratingScore: 8 }), null)).toBe(true)
    expect(keepRecordForTopicRecommend(postUse({ ratingScore: 8 }), undefined)).toBe(true)
    // code 精确命中 → 保留（满分好评仍受满分过滤约束）
    expect(keepRecordForTopicRecommend(postUse({
      ratingScore: 8,
      customerCode: 'C-001',
    }), index)).toBe(true)
    expect(keepRecordForTopicRecommend(postUse({
      ratingScore: 10,
      customerCode: 'C-001',
      feedbackReasonTexts: ['功能有缺失'],
    }), index)).toBe(true)
    // code 命中但满分好评无负面 → 剔除（满分过滤对溯源命中记录同样适用）
    expect(keepRecordForTopicRecommend(postUse({
      ratingScore: 10,
      customerCode: 'C-001',
    }), index)).toBe(false)
    // name+product 联合命中（无 code）→ 保留；name 命中但 product 不匹配 → 剔除
    expect(keepRecordForTopicRecommend(postUse({
      ratingScore: 8,
      customerName: '溯源客户乙',
      product: '共享带宽',
      productName: '共享带宽',
    }), index)).toBe(true)
    expect(keepRecordForTopicRecommend(postUse({
      ratingScore: 8,
      customerName: '溯源客户乙',
      product: '云主机',
      productName: '云主机',
    }), index)).toBe(false)
    // 有 code 但 code 不在索引、name+product 在索引 → 不联合回退（code 优先，未命中即剔除）
    expect(keepRecordForTopicRecommend(postUse({
      ratingScore: 8,
      customerCode: 'C-999',
      customerName: '溯源客户乙',
      product: '共享带宽',
      productName: '共享带宽',
    }), index)).toBe(false)
  })

  it('keeps non-10 traced post-use and all tickets', () => {
    const index = tracedIndex()
    expect(keepRecordForTopicRecommend(postUse({ ratingScore: 8, customerCode: 'C-001' }), index)).toBe(true)
    expect(keepRecordForTopicRecommend({
      id: 't1',
      dataSourceType: 'complaint_ticket',
      product: '弹性公网IP',
    })).toBe(true)
    const filtered = filterRecordsForTopicRecommend([
      postUse({ id: 'drop-no-trace', ratingScore: 8 }),
      postUse({ id: 'keep-callback', channel: 'callback', ratingScore: 8 }),
      postUse({ id: 'keep-traced', ratingScore: 8, customerCode: 'C-001' }),
      { id: 'ticket', dataSourceType: 'consultation_ticket', product: '弹性公网IP' },
    ], index)
    expect(mapIds(filtered)).toEqual(['keep-callback', 'keep-traced', 'ticket'])
  })

  it('①-A 索引构建：code 优先入 codeKeys；无 code 行按 name+product 联合入键集', () => {
    const index = buildTracedCustomerIndex([
      { customerName: '甲公司', customerCode: 'C-1', productName: '弹性公网IP' },
      { customerName: '乙公司', customerCode: '', productName: '共享带宽' },
      { customerName: '', customerCode: '', productName: '云主机' }, // 无标识不入索引
      { customerName: '丙公司', customerCode: '', productName: '' }, // 无产品不入联合键
    ])
    expect(index.codeKeys.has('c-1')).toBe(true)
    expect(index.nameProductKeys.has('乙公司|共享带宽')).toBe(true)
    expect(index.nameProductKeys.size).toBe(1)
    // normalizeIdentityText 会去空白/括号/小写化：构建与匹配两侧同判据
    expect(buildTracedCustomerIndex([
      { customerName: ' 乙（公司）', productName: '共享 带宽' },
    ]).nameProductKeys.has('乙公司|共享带宽')).toBe(true)
  })

  it('countTopicRecommendExclusions 与 filter 同判据单源（新口径差值）', () => {
    const index = tracedIndex()
    const rows = [
      postUse({ id: 'a', ratingScore: 8 }), // console 未命中 → excluded
      postUse({ id: 'b', channel: 'callback', ratingScore: 10 }), // callback 满分好评 → excluded
      postUse({ id: 'c', ratingScore: 8, customerCode: 'C-001' }), // 命中 → kept
      { id: 'd', dataSourceType: 'complaint_ticket' }, // 工单 → kept
    ]
    const stat = countTopicRecommendExclusions(rows, index)
    expect(stat).toEqual({ total: 4, kept: 2, excluded: 2 })
  })
})
