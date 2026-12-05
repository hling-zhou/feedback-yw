import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import VoiceOfCustomer from '../VoiceOfCustomer.jsx'

vi.mock('antd', () => ({
  Button: ({ children, onClick }) => (children ? `<button onClick="${onClick ? 'x' : ''}">${children}</button>` : ''),
  Typography: {
    Text: ({ children }) => `<span>${children || ''}</span>`,
  },
}))

function render(el) {
  return renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>)
}

/** @type {any} 与库内既有宽类型惯例同族（对象字面量 prop 精确类型交集报 TS2322，历史家族同型） */
const voice = {
  total: 4133,
  negativeRate: 0.05,
  distinctCustomerCount: 12,
  monthCounts: { '2026-10': 20 },
  quotes: [
    {
      id: '1', recordId: '1', ticketId: 'T-1', sourceLabel: '投诉',
      product: '弹性公网IP', customerName: '某客户', text: '申请 500M 带宽被限速，业务受影响',
      href: '/feedbacks?ticketId=T-1',
    },
  ],
  quoteClusters: [{ key: '带宽限速', count: 30 }],
  sourceResonance: { rows: [{ sourceType: 'complaint_ticket', count: 22, negative: 20, negativeRate: 0.9 }] },
  unresolvedSignals: [],
  expectation: { count: 5, total: 100, rate: 0.05 },
  corpus: 'full',
  matchNote: '按产品/问题关键词匹配',
}

describe('VoiceOfCustomer ②章渲染', () => {
  it('五要素齐：语境行/引述/诉求簇/期望信号/章头', () => {
    const html = render(<VoiceOfCustomer voice={voice} />)
    expect(html).toContain('② 客户在说什么')
    expect(html).toContain('样本 4133 条')
    expect(html).toContain('客户 12 名')
    expect(html).toContain('申请 500M 带宽被限速，业务受影响')
    expect(html).toContain('带宽限速 ×30')
    expect(html).toContain('期望表述')
  })

  it('来源共振语境行渲染（DATA_SOURCE_LABELS 单源映射）', () => {
    const html = render(<VoiceOfCustomer voice={voice} />)
    expect(html).toContain('投诉工单 22 条')
  })

  it('负向率取整显示', () => {
    const html = render(<VoiceOfCustomer voice={voice} />)
    expect(html).toContain('负向 5%')
  })

  it('无引语时如实空态（不造假）', () => {
    const html = render(<VoiceOfCustomer voice={{ ...voice, quotes: [], total: 0, negativeRate: 0, distinctCustomerCount: 0, sourceResonance: { rows: [] }, expectation: { count: 0, total: 0 } }} />)
    expect(html).toContain('当前周期未采集到客户原话')
  })

  it('未解决信号行如实披露', () => {
    const html = render(<VoiceOfCustomer voice={{ ...voice, unresolvedSignals: ['匹配记录均无客户原话可用（原文缺失）'] }} />)
    expect(html).toContain('匹配记录均无客户原话可用')
  })

  it('corpus=list 时披露「语料为摘要形态」', () => {
    const html = render(<VoiceOfCustomer voice={{ ...voice, corpus: 'list' }} />)
    expect(html).toContain('语料为摘要形态')
  })
})
