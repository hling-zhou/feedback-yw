import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('TopicBriefView layout', () => {
  const src = readFileSync(
    resolve(import.meta.dirname, 'TopicBriefView.jsx'),
    'utf8',
  )

  function marker(label) {
    const index = src.indexOf(label)
    expect(index, `missing marker: ${label}`).toBeGreaterThan(-1)
    return index
  }

  it('reads as pyramid: conclusion → sticky toc → insight chapters → evidence layer', () => {
    const board = marker('PRIORITY_STYLES[urgency.level]')
    const judgment = marker('text-[17px] font-medium leading-relaxed text-ink-900">{bodyText(conclusionText)}')
    const actionGrid = marker("['做什么', action.what]")
    const sourceMix = marker('data-testid="source-mix"')
    const attribution = marker('归因线索：{attributionText}')
    const trend = marker('<TrendCompare recentAvg')
    const nav = marker('aria-label="报告章节"')
    const sticky = marker('page-sticky-chrome')
    const qualitative = marker('title="客户在说什么"')
    const why = marker('title="为什么发生"')
    const recs = marker('title="建议怎么办"')
    const evidence = marker('id="evidence"')
    const library = marker('在反馈库查看全部')
    marker('各维度明细')
    marker('全部用户原话')
    marker('旁证与缺口')
    marker('交叉核对')
    marker('环比与对比明细')
    marker('依据与口径')
    marker('依据 {sourceIds.length} 条')
    marker('quote-list')
    marker('ensureTopicAnalysis')
    // 五段结构（12-05 重写契约）：撤 quantitative/comparisons 章——
    // 月度图挪①结论卡，对比信号归位（①占比行/②语境行/⑤compare 面板），不再独立成章。
    expect(src).not.toContain('title="规模与结构"')
    expect(src).not.toContain('title="哪里不一样"')
    expect(src).not.toContain('id="comparisons"')
    expect(src).not.toContain('竞争假说')

    expect(board).toBeLessThan(judgment)
    expect(judgment).toBeLessThan(actionGrid)
    expect(actionGrid).toBeLessThan(sourceMix)
    expect(sourceMix).toBeLessThan(attribution)
    expect(attribution).toBeLessThan(trend)
    expect(trend).toBeLessThan(nav)
    expect(nav).toBeLessThan(sticky)
    expect(sticky).toBeLessThan(qualitative)
    expect(qualitative).toBeLessThan(why)
    expect(why).toBeLessThan(recs)
    expect(recs).toBeLessThan(evidence)
    expect(evidence).toBeLessThan(library)
    expect(src).toMatch(/className="quote-list"/)
    expect(src).not.toContain('InsightCard')
    expect(src).not.toContain('Typography.Title level={5}')
  })

  it('keeps 用户原话 wording exclusive to the evidence quotes panel label', () => {
    expect(src.match(/用户原话/g)?.length || 0).toBe(1)
  })

  it('evidence layer defaults to collapsed via controlled Collapse with empty initial state', () => {
    marker('useState([])')
    marker('activeKey={openPanels}')
    marker('onChange={(keys) => setOpenPanels')
    const controlled = marker('activeKey={openPanels}')
    const collapseItems = marker('items={[')
    expect(controlled).toBeLessThan(collapseItems)
  })
})
