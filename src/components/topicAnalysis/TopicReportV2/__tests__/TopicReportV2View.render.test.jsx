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
    { id: 'rec-verify-hypotheses', type: 'investigate', title: '按优先级验证机制假说', why: '2 条假说待验证，排序与陈述见「为什么发生」章。', text: '从佐证记录入口逐条复核假说是否成立，再决定是否立项。', sourceIds: ['1', '2', '3', '7'] },
  ],
  llmApplied: false,
}

describe('RecommendationsCard ④章渲染', () => {
  it('三类字段齐：type 徽标/标题/为什么/行动句/依据入口', () => {
    const html = renderToStaticMarkup(<RecommendationsCard recommendations={recommendations} />)
    expect(html).toContain('④ 建议怎么办')
    expect(html).toContain('建议由规则层对账产出；AI 建议已标注，依据锚定真实记录与举措')
    expect(html).toContain('跟进')
    expect(html).toContain('验证')
    expect(html).toContain('先跟进已有举措')
    expect(html).toContain('带宽策略优化')
    expect(html).toContain('为什么：')
    expect(html).toContain('依据 4 条')
  })

  it('AI 建议行：AI badge + 文本 + 依据入口（isAiSuggested 渲染）', () => {
    const html = renderToStaticMarkup(
      <RecommendationsCard recommendations={{ items: [
        { id: 'rec-ai-0', type: 'ai_recommend', title: 'AI 建议', why: '', text: '对配额类工单增加审批进度自动通知，减少重复催单。', sourceIds: ['q1', 'q2'], isAiSuggested: true },
      ], llmApplied: true }} />,
    )
    expect(html).toContain('审批进度自动通知')
    expect(html).toContain('AI 建议')
    expect(html).toContain('依据 2 条')
  })

  it('12-07 单列行式：行为句为主体、理由为小字副行、无悬空「为什么：」前缀', () => {
    const html = renderToStaticMarkup(
      <RecommendationsCard recommendations={{ items: [
        { id: 'rec-verify-hypotheses', type: 'investigate', title: '按优先级验证机制假说', why: '2 条假说待验证。', text: '从佐证记录入口逐条复核。', sourceIds: ['1'] },
        { id: 'rec-ai-0', type: 'ai_recommend', title: 'AI 建议', why: '', text: '对配额类工单增加审批进度自动通知。', sourceIds: ['q1'], isAiSuggested: true },
      ], llmApplied: true }} />,
    )
    // 不再使用三列 grid 骨架
    expect(html).not.toContain('sm:grid-cols-')
    // AI 行 why 为空 → 不渲染「为什么：」前缀（悬空前缀缺陷修复）
    const aiSegment = html.split('AI 建议').pop()
    expect(aiSegment).not.toContain('为什么：')
    // 行动句作为主体呈现（text-sm 主字号）
    expect(html).toContain('对配额类工单增加审批进度自动通知。')
    // 理由以小字副行存在（非空时）
    expect(html).toContain('2 条假说待验证。')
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

  it('Wave1 ⑤：deepReadState 从 reportV2 顶层下发到 ③章（unavailable 态文案可见）', () => {
    const reportV2 = /** @type {any} */ ({
      version: 2,
      topic: { type: 'product_issue', product: '弹性公网IP', problemKey: '带宽限速' },
      periodLabel: '近6个月',
      deepReadState: 'unavailable',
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
    })
    const html = renderToStaticMarkup(<TopicReportV2View reportV2={reportV2} />)
    expect(html).toContain('LLM 未配置，未启用深读')
  })
})
