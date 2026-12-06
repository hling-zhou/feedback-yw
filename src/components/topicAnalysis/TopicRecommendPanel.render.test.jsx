import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('antd', () => ({
  Button: ({ children, ...rest }) => h('button', { disabled: rest?.disabled }, children || ''),
  Empty: ({ description }) => h('div', null, description || ''),
  Segmented: () => h('div'),
  Space: ({ children }) => h('div', null, children),
  Spin: () => h('div'),
  Tag: ({ children, color }) => h('span', color ? { className: `tag-${color}` } : null, children || ''),
  Typography: {
    Text: ({ children }) => h('span', null, children || ''),
  },
}))

vi.mock('react-router-dom', () => ({
  Link: ({ children }) => h('a', null, children || ''),
}))

const TopicRecommendPanel = (await import('./TopicRecommendPanel.jsx')).default

/**
 * 12-06 拍板三要素渲染守卫：生成时间透出 / AI 聚题徽标 / 抽样口径说明。
 * 真渲染（renderToStaticMarkup）——纯源码正则够不着条件渲染分支。
 */

const baseProps = {
  cards: [
    {
      id: 'llm:题A',
      type: 'common_issue',
      typeLabel: '共性问题专题',
      title: '带宽配额与人工提额',
      llmGenerated: true,
      sampleSize: 12,
      periodLabel: '近6个月',
      intro: '',
      whyNow: '',
      evidenceQuotes: [],
    },
    {
      id: 'rule-card-1',
      type: 'product_issue',
      typeLabel: '产品问题专题',
      title: '云主机性能',
      llmGenerated: false,
      sampleSize: 300,
      periodLabel: '近6个月',
      intro: '',
      whyNow: '',
      evidenceQuotes: [],
    },
  ],
  reports: [],
  typeFilter: 'all',
  onTypeFilter: () => {},
  onAdopt: () => {},
}

function render(el) {
  return renderToStaticMarkup(el)
}

describe('TopicRecommendPanel 12-06 三要素渲染', () => {
  it('生成时间：generatedAt 按浏览器本地时区透出（savedAt 是 ISO UTC 串，禁止直截）', () => {
    const iso = '2026-12-06T18:00:00.000Z'
    const html = render(<TopicRecommendPanel {...baseProps} generatedAt={iso} />)
    // 期望值在测试内用同一 Date 的本地时间计算——断言"本地时区转换"行为本身，
    // 跨时区健壮：组件若回退 slice 直截 UTC，非 UTC 环境跑必红。
    const d = new Date(iso)
    const pad = (n) => String(n).padStart(2, '0')
    const expected = `生成于 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    expect(html).toContain(expected)
  })

  it('generatedAt 缺省 → 不显示生成时间（不造假）', () => {
    const html = render(<TopicRecommendPanel {...baseProps} generatedAt={null} />)
    expect(html).not.toContain('生成于')
  })

  it('AI 聚题徽标：llmGenerated 卡有、规则卡无', () => {
    const html = render(<TopicRecommendPanel {...baseProps} />)
    expect(html).toContain('AI 聚题')
    // 只有一张 llm 卡 → 徽标恰好一次
    expect(html.match(/AI 聚题/g)?.length).toBe(1)
  })

  it('抽样口径说明：每卡脚注一行（业务语言，不提实现）', () => {
    const html = render(<TopicRecommendPanel {...baseProps} />)
    expect(html).toContain('抽样识别')
    expect(html).toContain('全量匹配')
  })
})
