/**
 * 反馈库列表「省代表回访」列按 customerVisitId 取回访记录（2026-12-18 设计 D22，批次 D8）。
 * 真渲染三场景：①带 id 且找到记录 → 显示记录内容；②带 id 但找不到 → 显示「—」、不回退旧快照；
 * ③无 id、带旧 customerVisit 快照 → 照旧显示快照（存量回退）。
 * 抽屉「省代表回访」块同源消费 resolveCustomerVisit，行为由 visitRecords.test.js 覆盖，
 * 源码锚定见 FeedbackDrawer.layout.test.js。
 */
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import FeedbackTable from './FeedbackTable.jsx'
import { indexVisitsById } from '../lib/postUseRating/visitRecords.js'

const visitById = indexVisitsById([
  { id: 'visit-web', internalConclusion: '按 id 取到的内部结论', feedbackSummary: '' },
  { id: 'visit-summary', internalConclusion: '', feedbackSummary: '按 id 取到的摘要' },
])

/** 渲染单行表格，返回数据行「省代表回访」列单元格的纯文本（其余列全部隐藏，数据行只剩这一个 td） */
function renderVisitCellText(record) {
  // 组件的 onSelect/keyCustomers/resize 在解构参数中无默认值，TS 推断为必填 prop；本用例不触发这些行为，按 any 传参
  // eslint-disable-next-line react/no-children-prop
  const html = renderToStaticMarkup(
    createElement(FeedbackTable, /** @type {any} */ ({
      items: [{ id: 'r-d8', dataSourceType: 'post_use_rating', importMonth: '2026-10', productName: '云监控', channel: 'console', ratingScore: 8, commentText: '对照意见', ...record }],
      dataSource: 'post_use_rating',
      reviewEnabled: false,
      hiddenColumns: new Set(['channel', 'ratingScore', 'product', 'importMonth', 'importBatchName', 'customerName', 'rawText', 'journeyL1', 'dataSourceType']),
      stickyOffset: 0,
      customerVisitById: visitById,
    })),
  )
  // antd 在 tbody 开头渲染一行 aria-hidden 测量行；数据行带 data-row-key={rowKey}
  const row = html.slice(html.indexOf('data-row-key="r-d8"'))
  expect(row.length, 'data row rendered').toBeGreaterThan(0)
  // 切片从 "<td " 之后开始，先丢掉 td 自身的属性，再去掉内部标签
  const cell = (row.split('<td ').slice(1)[0] || '').split('</td>')[0]
  return cell.slice(cell.indexOf('>') + 1).replace(/<[^>]+>/g, '').trim()
}

describe('FeedbackTable 省代表回访列按 customerVisitId 取内容（D22）', () => {
  it('明细带 customerVisitId 且能找到回访记录 → 显示回访记录的内容（有 id 时不读旧快照）', () => {
    expect(renderVisitCellText({ customerVisitId: 'visit-web', customerVisit: { internalConclusion: '旧快照结论' } })).toBe('按 id 取到的内部结论')
    expect(renderVisitCellText({ customerVisitId: 'visit-summary' })).toBe('按 id 取到的摘要')
  })

  it('带 id 但找不到回访记录（已删除）→ 显示「—」，不回退旧快照', () => {
    expect(renderVisitCellText({ customerVisitId: 'visit-gone', customerVisit: { internalConclusion: '旧快照结论' } })).toBe('—')
  })

  it('明细没有 id、带旧 customerVisit 快照 → 照旧显示快照内容（存量显示不变）', () => {
    expect(renderVisitCellText({ customerVisit: { internalConclusion: '旧快照结论' } })).toBe('旧快照结论')
  })

  it('既无 id 也无快照 → 显示「—」', () => {
    expect(renderVisitCellText({})).toBe('—')
  })
})
