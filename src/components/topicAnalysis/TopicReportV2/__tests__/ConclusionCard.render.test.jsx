import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import ConclusionCard from '../ConclusionCard.jsx'

vi.mock('antd', () => ({
  Typography: {
    Text: ({ children }) => `<span>${children || ''}</span>`,
  },
}))

/**
 * ①结论卡真渲染守卫：①卡四格数字全部可手工复算（conclusion.test.js 数据层已对拍），
 * 渲染层只验证「数字到达了 DOM」——与数据层测试互补，不重复断言数字正确性。
 */
const conclusion = {
  priority: 'high',
  title: '弹性公网IP · 带宽限速',
  titlePolishedByLlm: false,
  headline: '',
  scenarios: ['worsening'],
  metrics: {
    sampleSize: 4133,
    negativeRate: 0.0527,
    recentCount: 6,
    baselineCount: 4,
    shareRatioText: '占同产品全部记录 10.0%',
    shareSparse: false,
    sameProductTotal: 90,
  },
  monthCounts: { '2026-03': 4, '2026-04': 6, '2026-05': 8, '2026-06': 3, '2026-07': 2, '2026-08': 28 },
  window: { recent: ['2026-05', '2026-06', '2026-07', '2026-08'], baseline: ['2026-03', '2026-04'] },
}

function render(el) {
  return renderToStaticMarkup(el)
}

describe('ConclusionCard ①结论卡渲染', () => {
  it('P 级徽标：high → 重点关注（红）', () => {
    const html = render(<ConclusionCard conclusion={conclusion} />)
    expect(html).toContain('重点关注')
    expect(html).toContain('bg-red-50')
  })

  it('P 级徽标：normal → 常规关注（灰）', () => {
    const html = render(<ConclusionCard conclusion={{ ...conclusion, priority: 'normal', scenarios: [] }} />)
    expect(html).toContain('常规关注')
    expect(html).not.toContain('重点关注')
    expect(html).not.toContain('趋势上行')
  })

  it('四格数字全部到达 DOM（样本/负向率/环比/占比）', () => {
    const html = render(<ConclusionCard conclusion={conclusion} />)
    expect(html).toContain('4133 条')
    expect(html).toContain('5%')
    expect(html).toContain('+2')
    expect(html).toContain('近期 6 / 基线 4')
    expect(html).toContain('占同产品全部记录 10.0%')
    expect(html).toContain('同产品全部 90 条')
  })

  it('标题占位态如实披露（Wave1 ⑤：结果陈述，failed/invalid_output 态下不误导）', () => {
    const html = render(<ConclusionCard conclusion={conclusion} />)
    expect(html).toContain('标题暂为标签直拼，未应用 LLM 命名')
  })

  it('headline 空不渲染结论句行', () => {
    const html = render(<ConclusionCard conclusion={conclusion} />)
    // headline='' → 无结论句 <p> 节点（scenarios 之外的叙述行）
    expect(html).not.toMatch(/<p[^>]*>\s*<\/p>/)
  })

  it('worsening 场景渲染趋势上行徽标', () => {
    const html = render(<ConclusionCard conclusion={conclusion} />)
    expect(html).toContain('趋势上行')
  })

  it('趋势图：≥2 月数据渲染图区块；<2 月整块不出现（宿主 div 真渲染）', () => {
    const html = render(<ConclusionCard conclusion={conclusion} />)
    // recharts SSR 不渲染内部（第一版 TopicBriefView 同判据先例）——
    // 真渲染只能断言图宿主区块出现；图内配色走源码 marker
    expect(html).toContain('h-24')
    const sparse = render(<ConclusionCard conclusion={{ ...conclusion, monthCounts: { '2026-08': 28 } }} />)
    expect(sparse).not.toContain('h-24')
  })

  it('趋势图尖峰月配色与 Tooltip 打标走源码 marker（SSR 测不了 recharts 内部，第一版同款判据）', () => {
    const src = readFileSync(resolve(import.meta.dirname, '../ConclusionCard.jsx'), 'utf8')
    expect(src).toContain("row.spike ? '#F59E0B' : '#93C5FD'")
    expect(src).toContain('（含批量导入）')
    expect(src).toContain('spikeMonth')
    expect(src).toContain('labelFormatter')
  })
})
