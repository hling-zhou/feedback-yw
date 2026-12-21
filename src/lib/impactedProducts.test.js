import { describe, expect, it } from 'vitest'
import {
  buildImpactedProductsFromPostUseItems,
  buildImpactedProductsFromRecords,
  formatImpactedProductsInline,
  mergeImpactedProducts,
} from './impactedProducts.js'

/**
 * mergeImpactedProducts（12-21 跨档关联同步）：工单/留观档举措的「影响产品」
 * = 工单产品 + 回访/溯源产品，同名条数相加；排序口径与两个构建函数一致（条数降序，同条数按名）。
 */
describe('mergeImpactedProducts', () => {
  it('同名产品条数相加，异名产品并列（工单侧与回访/溯源侧各有弹性公网IP）', () => {
    /** @type {Partial<import('./types.js').FeedbackRecord>[]} */
    const ticketRecords = [
      { ticketId: 'T-001', product: '弹性公网IP' },
      { ticketId: 'T-002', product: '弹性公网IP' },
      { ticketId: 'T-003', product: '云主机' },
    ]
    const ticketSide = buildImpactedProductsFromRecords(
      /** @type {import('./types.js').FeedbackRecord[]} */ (ticketRecords),
    )
    const postUseSide = buildImpactedProductsFromPostUseItems([
      { product: '弹性公网IP' },
      { productName: '云专线' },
    ])
    expect(mergeImpactedProducts(ticketSide, postUseSide)).toEqual([
      { name: '弹性公网IP', count: 3 },
      { name: '云主机', count: 1 },
      { name: '云专线', count: 1 },
    ])
  })

  it('结果按条数降序、同条数按名排序，与构建函数同序（共用 sortedEntries）', () => {
    // 不硬编码 locale 排序结果：断言合并结果与「先经构建函数再合并」的顺序逐项一致
    const entries = [
      { name: 'VPC', count: 1 },
      { name: '云专线', count: 1 },
      { name: 'BCC', count: 2 },
    ]
    const viaBuild = mergeImpactedProducts(buildImpactedProductsFromRecords([]), entries)
    const direct = mergeImpactedProducts(entries.slice(0, 1), entries.slice(1))
    expect(direct).toEqual(viaBuild)
    // 条数降序是确定的：BCC(2) 必居首
    expect(direct[0]).toEqual({ name: 'BCC', count: 2 })
    expect(direct).toHaveLength(3)
  })

  it('一侧为空 / 两侧均空 / 入参缺省：不抛错、结果如实', () => {
    const single = [{ name: '云专线', count: 2 }]
    expect(mergeImpactedProducts(single, [])).toEqual(single)
    expect(mergeImpactedProducts([], single)).toEqual(single)
    expect(mergeImpactedProducts([], [])).toEqual([])
    expect(mergeImpactedProducts(undefined, null)).toEqual([])
    expect(formatImpactedProductsInline(mergeImpactedProducts(null, undefined))).toBe('')
  })

  it('空名条目被丢弃、非法条数按 0 计（不产生 NaN）', () => {
    expect(
      mergeImpactedProducts(
        [{ name: '  ', count: 5 }],
        [
          /** @type {{ name: string; count: number }} */ (
            /** @type {unknown} */ ({ name: '云专线', count: 'x' })
          ),
          { name: '云专线', count: 1 },
        ],
      ),
    ).toEqual([{ name: '云专线', count: 1 }])
  })
})
