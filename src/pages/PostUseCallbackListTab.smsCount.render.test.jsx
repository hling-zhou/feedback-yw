import React from 'react'
import fs from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// ── 短信独立条目计数守卫（2026-12-20 设计 D7 修订，取代 12-19 的「并入去重」口径） ──
// 短信与官网在清单中是两类独立条目（键前缀 s: / q:），同客户同产品同月各占一行、分别出现在
// 「官网问卷类」与「短信渠道」两个 tab。计数直接相加，不再按 itemKey 去重。
// 发送/存档时两行合并为一条（身份 q: 键），所以「已纳入」按合并后的 q: 键判定：两个 tab 的行一起显示。
//
// fixture：同客户同产品同月，r1 官网低分（6 分）+ r2 短信低分（4 分）→ 2 个条目（q: 与 s: 各一）。
// 预期：全部产品 (2)；官网 tab (1)；短信 tab (1)。
//
// 本守卫双层锚定：
// ① 渲染层：SSR 断言计数（构建函数不 mock，喂真实输入）；
// ② 源码层：「已纳入」必须按合并键（inclusionKeyOf → toMergedFollowupKey，s: → q:）判定。
//    SSR 不执行 useEffect 异步加载，服务端「已纳入」标记进不了静态标记，行为断言只能落源码层；
//    合并规则本身（s: → q:、两行只计一次）由 lib 层 callbackFollowupTables.test.js 覆盖。

vi.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => ({ user: { id: 'u1', username: 'admin', role: 'admin' }, can: () => true }),
}))

vi.mock('../context/InsightsContext.jsx', () => {
  const base = (over) => ({
    dataSourceType: 'post_use_rating',
    importMonth: '2026-06',
    product: '弹性公网IP',
    productName: '弹性公网IP',
    customerName: '中测试客户甲',
    customerCode: 'E00020221031001',
    ...over,
  })
  return {
    useInsights: () => ({
      feedbacks: [
        base({ id: 'r1', channel: 'console', ratingScore: 6 }),
        base({ id: 'r2', channel: 'sms', ratingScore: 4, scene: '移动云产品使用场景' }),
      ],
      currentPeriod: {
        id: 'period:month:2026-06',
        label: '2026年6月',
        granularity: 'month',
        anchorYear: 2026,
        anchorMonth: 6,
      },
      settings: { postUseKeyCustomers: [] },
    }),
  }
})

vi.mock('../lib/productCatalogLoader.js', () => ({
  getCatalogProducts: () => [],
}))

vi.mock('../lib/postUseJiraClient.js', () => ({
  archivePostUseJiraItems: vi.fn(),
  listAssignees: vi.fn(async () => ({ users: [] })),
  listPostUseCallbackDecisions: vi.fn(async () => ({ items: [] })),
  listPostUseJiraItems: vi.fn(async () => ({ items: [] })),
  listPostUseVisitDispatch: vi.fn(async () => ({
    // 服务端已存的「已纳入省代表回访」标记：发送时两行合并，身份是官网键 q:…
    items: [{ itemKey: 'q:E00020221031001:弹性公网IP:2026-06', sourceType: 'questionnaire' }],
  })),
  markPostUseVisitDispatch: vi.fn(),
  upsertPostUseCallbackDecisions: vi.fn(),
}))

vi.mock('../lib/postUseVisitClient.js', () => ({
  batchPreloadPostUseVisits: vi.fn(),
}))

vi.mock('../lib/postUseRating/callbackRecommendationsExport.js', () => ({
  downloadPostUseCallbackRecommendationsExcel: vi.fn(),
}))

import PostUseCallbackListTab from './PostUseCallbackListTab.jsx'

const source = fs.readFileSync(new URL('./PostUseCallbackListTab.jsx', import.meta.url), 'utf8')

const html = renderToStaticMarkup(
  React.createElement(PostUseCallbackListTab, {
    onOpenTicket: () => {},
    onNavigateToTrace: () => {},
  }),
)

describe('PostUseCallbackListTab 短信独立条目计数守卫（官网行与短信行各数一次；已纳入按合并键联动）', () => {
  it('渲染层：同客户同产品同月的官网条目与短信条目是两条，全部产品计数为 2', () => {
    expect(html).toContain('全部产品 (2)')
    expect(html).not.toContain('全部产品 (1)')
  })

  it('渲染层：官网 tab 与短信 tab 各显示 1 条', () => {
    expect(html).toContain('官网问卷类建议回访(1)')
    expect(html).toContain('短信渠道(1)')
    expect(html).not.toContain('短信渠道(2)')
  })

  it('源码层：「已纳入」按合并后的 q: 键判定（inclusionKeyOf → toMergedFollowupKey），计数源与两个 tab 的行过滤都消费它', () => {
    // 合并键定义：短信行 s: → q:，官网行原样（回潮为直接读 row.itemKey 即红）
    expect(source).toContain("import { toMergedFollowupKey } from '../lib/postUseRating/callbackRecommendations.js'")
    expect(source).toContain('function inclusionKeyOf(row) {')
    expect(source).toContain("return toMergedFollowupKey(row?.itemKey || '')")
    // 计数源：「已纳入」按合并键判定（短信行与同组官网行同状态）
    expect(source).toContain('const key = inclusionKeyOf(item)')
    expect(source).toContain('if (filterDispatchedOnly && !isDispatched(key)) return false')
    // 两个 tab 的行过滤都走合并键（任一 tab 退回原键即红）
    expect(source).toContain('if (flag === \'needCustomerVisit\' && isDispatched(inclusionKeyOf(row))) {')
    expect(source).toContain('const key = inclusionKeyOf(row)')
    // 回潮断言：短信 tab 的行过滤（filteredSmsRows）不得退回按原始 s: 键判「已纳入」
    //（投诉回访类 nonTenRecords 全为 q: 键、已合并的导出行身份也是 q:，无合并语义，不在拦截范围）
    const smsFilterBlock = (source.match(/const filteredSmsRows = useMemo\([\s\S]*?\n  \}, \[/) || [''])[0]
    expect(smsFilterBlock).not.toBe('')
    expect(smsFilterBlock).toContain('const key = inclusionKeyOf(row)')
    expect(smsFilterBlock).not.toContain('isArchived(row.itemKey')
    expect(smsFilterBlock).not.toContain('isDispatched(row.itemKey')
  })
})
