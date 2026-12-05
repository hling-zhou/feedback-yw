import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import EvidencePanel from '../EvidencePanel.jsx'

vi.mock('antd', () => ({
  Button: ({ children }) => (children ? <button>{children}</button> : ''),
  Collapse: ({ items }) => items.map((item) => (
    <section key={item.key} data-panel={item.key}>
      <span>{item.label}</span>
      {item.children}
    </section>
  )),
  Typography: {
    Text: ({ children }) => <span>{children || ''}</span>,
  },
}))

/**
 * ⑤证据面板渲染守卫。
 *
 * Collapse mock 为「全展开」形态——SSR 下受控 Collapse 默认不渲染 children，
 * mock 掉以后四组内容全量进初始 HTML，可断言折叠组内数字与打标。
 *
 * 断言数字与 conclusion.test.js（数据层对拍）同源。
 */
const panel = {
  monthOverMonth: [
    { month: '2026-07', prev: '2026-06', count: 2, delta: -1, importBatchArtifact: false },
    { month: '2026-08', prev: '2026-07', count: 28, delta: 26, importBatchArtifact: true },
  ],
  spikeMonth: '2026-08',
  dimensions: [
    { key: 'problem', rows: [{ name: '带宽限速', count: 30 }] },
    { key: 'journeyL1', rows: [{ name: '使用中', count: 20 }, { name: '开通', count: 10 }] },
  ],
  bySource: [
    { sourceType: 'complaint_ticket', count: 22, negative: 20, negativeRate: 0.91 },
    { sourceType: 'post_use_survey', count: 4111, negative: 0, negativeRate: 0 },
  ],
  sample: { total: 4133, negative: 20, distinctCustomerCount: 12 },
}

describe('EvidencePanel ⑤证据折叠渲染', () => {
  it('四折叠组键齐（mom/dims/sources/sample）', () => {
    const html = renderToStaticMarkup(<EvidencePanel panel={panel} />)
    expect(html).toContain('data-panel="mom"')
    expect(html).toContain('data-panel="dims"')
    expect(html).toContain('data-panel="sources"')
    expect(html).toContain('data-panel="sample"')
  })

  it('环比明细：尖峰月打标「含批量导入」（口径⑥）', () => {
    const html = renderToStaticMarkup(<EvidencePanel panel={panel} />)
    expect(html).toContain('28 条')
    expect(html).toContain('环比 +26')
    expect(html).toContain('含批量导入')
    expect(html).toContain('环比 -1')
  })

  it('打标只出现在尖峰行（出现次数 = 尖峰月数，非全行渲染）', () => {
    const html = renderToStaticMarkup(<EvidencePanel panel={panel} />)
    const badges = html.match(/含批量导入/g) || []
    expect(badges.length).toBe(1)
  })

  it('维度分布：problem 走 V2 键（带宽限速），journeyL1 如实分布', () => {
    const html = renderToStaticMarkup(<EvidencePanel panel={panel} />)
    // name 与 ×count 分属相邻两个 span（截断/计数分格渲染）——相邻结构断言，禁连写期望
    expect(html).toMatch(/带宽限速[\s\S]{0,120}?×30/)
    expect(html).toMatch(/使用中[\s\S]{0,120}?×20/)
    expect(html).toMatch(/开通[\s\S]{0,120}?×10/)
    expect(html).toContain('问题类型（V2 口径）')
  })

  it('记录构成：DATA_SOURCE_LABELS 单源映射（投诉工单）+ 负向计数', () => {
    const html = renderToStaticMarkup(<EvidencePanel panel={panel} />)
    expect(html).toContain('投诉工单')
    expect(html).toContain('22 条')
    expect(html).toContain('负向 20')
    expect(html).toContain('（91%）')
  })

  it('样本卡：总量/负向/客户数', () => {
    const html = renderToStaticMarkup(<EvidencePanel panel={panel} />)
    expect(html).toContain('总量 4133 条')
    expect(html).toContain('负向 20 条')
    expect(html).toContain('客户 12 名')
  })

  it('空面板如实空态（不造假）', () => {
    const html = renderToStaticMarkup(
      <EvidencePanel panel={{ monthOverMonth: [], spikeMonth: null, dimensions: [], bySource: [], sample: { total: 0, negative: 0, distinctCustomerCount: 0 } }} />,
    )
    expect(html).toContain('无法计算环比')
    expect(html).toContain('无维度数据')
    expect(html).toContain('无来源构成数据')
  })
})
