import { describe, expect, it, vi, beforeEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import LinkedTicketsCell from './LinkedTicketsCell.jsx'

/**
 * LinkedTicketsCell 的 postUseSources 三态（12-21 跨档关联同步）：
 * - null：宿主批量查询未返回 → 「加载中…」（用户拍板：此列等接口返回再出数字，不先小后大）；
 * - undefined：宿主不提供（会议待办页等既有调用方）→ 保持纯工单展示；
 * - 有数据：按钮文案追加「回访/溯源 N」。
 *
 * 注：antd Popover 弹层 hover 才挂载，SSR 不出弹层，气泡内条目为视觉面，真机验收。
 */

const ticketIds = ['T-001', 'T-002']
const feedbackByTicketId = new Map([
  ['T-001', { ticketId: 'T-001', product: '弹性公网IP', month: '2026-05' }],
  ['T-002', { ticketId: 'T-002', productName: '云主机', month: '2026-05' }],
])

function renderHtml(props) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <LinkedTicketsCell ticketIds={ticketIds} feedbackByTicketId={feedbackByTicketId} {...props} />
    </MemoryRouter>,
  )
}

describe('LinkedTicketsCell postUseSources 三态', () => {
  beforeEach(() => {
    vi.mock('../../lib/clipboard.js', () => ({ copyTextToClipboard: vi.fn() }))
  })

  it('postUseSources === null（批量数据未到）→ 加载中…，不显示工单数', () => {
    const html = renderHtml({ postUseSources: null })
    expect(html).toContain('加载中')
    expect(html).not.toContain('个工单')
  })

  it('postUseSources 缺省（宿主不提供）→ 纯工单展示，既有调用方行为不变', () => {
    const html = renderHtml({})
    expect(html).toContain('2 个工单')
    expect(html).not.toContain('加载中')
    expect(html).not.toContain('回访/溯源')
  })

  it('postUseSources 为空集（已返回、无回访/溯源关联）→ 仅显示工单数', () => {
    const html = renderHtml({ postUseSources: { traces: [], visits: [] } })
    expect(html).toContain('2 个工单')
    expect(html).not.toContain('回访/溯源')
    expect(html).not.toContain('加载中')
  })

  it('有回访/溯源关联 → 文案「N 个工单 · 回访/溯源 M」，M = traces + visits 条数', () => {
    const html = renderHtml({
      postUseSources: {
        traces: [{ id: 't1', product: '云专线', customerName: '甲公司', importMonth: '2026-05' }],
        visits: [
          { id: 'v1', productName: '弹性公网IP', customerName: '乙公司', importMonth: '2026-05' },
          { id: 'v2', productName: '弹性公网IP', customerName: '丙公司', importMonth: '2026-06' },
        ],
      },
    })
    expect(html).toContain('2 个工单 · 回访/溯源 3')
    expect(html).not.toContain('加载中')
  })

  it('无工单、仅有回访/溯源关联 → 显示「0 个工单 · 回访/溯源 N」（不落 —）', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LinkedTicketsCell
          ticketIds={[]}
          feedbackByTicketId={new Map()}
          postUseSources={{ traces: [{ id: 't1', product: '云专线' }], visits: [] }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain('0 个工单 · 回访/溯源 1')
  })

  it('无工单且无回访/溯源关联（已返回）→ —', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <LinkedTicketsCell
          ticketIds={[]}
          feedbackByTicketId={new Map()}
          postUseSources={{ traces: [], visits: [] }}
        />
      </MemoryRouter>,
    )
    expect(html).toContain('—')
    expect(html).not.toContain('加载中')
  })
})
