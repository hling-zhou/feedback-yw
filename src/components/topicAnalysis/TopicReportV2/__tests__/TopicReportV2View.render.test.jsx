import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import RecommendationsCard from '../RecommendationsCard.jsx'
import TopicReportV2View from '../TopicReportV2View.jsx'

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
 * ④章 + V2 容器渲染守卫：五段齐装 + ④章规则对账形态。
 */

const recommendations = {
  items: [
    { id: 'rec-follow', type: 'follow_up', title: '先跟进已有举措', why: '同产品库存中有 1 项开放举措。', text: '先跟进「带宽策略优化」，避免重复立项。', sourceIds: [] },
    { id: 'rec-verify-hyp-1', type: 'investigate', title: '验证假说：带宽限速', why: '带宽限速 相关记录 6 条', text: '从佐证记录（3 条）入手复核该假说是否成立。', sourceIds: ['1', '2', '3'] },
  ],
  llmApplied: false,
}

describe('RecommendationsCard ④章渲染', () => {
  it('三类字段齐：type 徽标/标题/为什么/行动句/依据入口', () => {
    const html = renderToStaticMarkup(<RecommendationsCard recommendations={recommendations} />)
    expect(html).toContain('④ 建议怎么办')
    expect(html).toContain('规则层对账')
    expect(html).toContain('跟进')
    expect(html).toContain('验证')
    expect(html).toContain('先跟进已有举措')
    expect(html).toContain('带宽策略优化')
    expect(html).toContain('为什么：')
    expect(html).toContain('依据 3 条')
  })

  it('样本不足如实态', () => {
    const html = renderToStaticMarkup(
      <RecommendationsCard recommendations={{ items: [{ id: 'rec-insufficient', type: 'collect', title: '样本不足', why: '没有可依据素材', text: '不基于当前样本给行动建议。', sourceIds: [] }], llmApplied: false }} />,
    )
    expect(html).toContain('样本不足')
    expect(html).toContain('不基于当前样本给行动建议')
  })
})

describe('TopicReportV2View 容器', () => {
  it('五段齐装：①②③④⑤ 章头全出现', () => {
    const reportV2 = {
      version: 2,
      topic: { type: 'product_issue', product: '弹性公网IP', problemKey: '带宽限速' },
      periodLabel: '近6个月',
      voice: {
        total: 10, negativeRate: 0.6, distinctCustomerCount: 3, matchedRecordIds: ['1'],
        quotes: [{ id: 'q1', recordId: '1', ticketId: 'T-1', text: '申请 500M 带宽被限速', sourceLabel: '投诉' }],
        quoteClusters: [], sourceResonance: { rows: [] }, unresolvedSignals: [], expectation: { count: 0, total: 0 },
        rootCauseLeads: [],
      },
      corpus: 'list',
      fullRecordCount: 0,
      conclusion: {
        priority: 'high', title: '弹性公网IP · 带宽限速', titlePolishedByLlm: false, headline: '',
        scenarios: [], metrics: {
          sampleSize: 10, negativeRate: 0.6, recentCount: 6, baselineCount: 4,
          shareRatioText: '占同产品全部记录 10.0%', shareSparse: false, sameProductTotal: 100,
        },
        monthCounts: { '2026-07': 4, '2026-08': 6 }, window: { recent: ['2026-08'], baseline: ['2026-07'] },
      },
      cause: { llm: null, rootCauseLeads: [], hypotheses: [], problemRows: [], sceneRows: [], journeyRows: [] },
      evidencePanel: { monthOverMonth: [], spikeMonth: null, dimensions: [], bySource: [], sample: { total: 0, negative: 0, distinctCustomerCount: 0 } },
    }
    const html = renderToStaticMarkup(<TopicReportV2View reportV2={reportV2} />)
    expect(html).toContain('重点关注')
    expect(html).toContain('② 客户在说什么')
    expect(html).toContain('③ 为什么发生')
    expect(html).toContain('④ 建议怎么办')
    expect(html).toContain('⑤ 证据')
  })

  it('reportV2 缺 conclusion → 如实提示不造假', () => {
    const html = renderToStaticMarkup(<TopicReportV2View reportV2={null} />)
    expect(html).toContain('报告数据缺失')
  })
})
