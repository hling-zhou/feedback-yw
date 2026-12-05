import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import TopicBriefView from './TopicBriefView.jsx'

/**
 * 金字塔三层真渲染守卫（P1 重构，PLAN-专题分析报告优化-实现计划.md）。
 *
 * 与 layout.test.js（源码 marker 顺序）互补：这里真的把组件渲染一遍，
 * 渲染路径上的 ReferenceError / TypeError / antd Collapse 结构错误直接让测试失败。
 *
 * 断言策略（对齐 AppShell.render.test.jsx 先例，吸取 Actions.render 假绿教训）：
 * - L1 完整性：P 级、四格、一句话判断、归因线索、趋势对比条在初始 HTML；
 * - L3 默认折叠：SSR 下受控 Collapse 不渲染 children → 明细/信息源表不在初始 HTML；
 * - 降级态：无 analysis.comparisons → 「哪里不一样」区块整块不出现（P2 前占位）；
 * - 旧报告：无 decision → 重算提示，不抛错。
 *
 * renderToStaticMarkup 不执行 useEffect，IntersectionObserver 天然不触发。
 */

function evidenceBrief(extras = {}) {
  return {
    topic: { title: '弹性公网IP · 带宽限速', type: 'product_issue' },
    scope: {
      periodLabel: '近9个月',
      total: 12,
      countsBySource: { complaint_ticket: 8, consultation_ticket: 4 },
      matchNote: '按产品/问题关键词匹配',
    },
    whyNow: '近期加重且涉及高价值客户',
    decision: {
      urgency: { level: 'P1', label: '排期处理', signals: ['近期加重', '高价值客户'] },
      action: { what: '评估带宽策略', owner: '产品', when: '本周评估', verify: '近期负向月均', type: 'investigate' },
      qualitative: { text: '弹性公网IP在调整带宽时遇到带宽限速', confidence: 'high', sourceIds: ['T-1'] },
      attribution: { text: '用户路径/场景可能相关', confidence: 'medium', sourceIds: ['T-1'] },
      metrics: {
        total: 12,
        negative: 5,
        negativeRate: 5 / 12,
        productCount: 2,
        monthCounts: { '2026-05': 3, '2026-06': 4, '2026-07': 2, '2026-08': 3 },
        recentAvg: 3,
        baselineAvg: 1,
        openActionCount: 1,
      },
    },
    sources: [
      { id: 'r1', ticketId: 'T-1', sourceLabel: '投诉', product: '弹性公网IP', customerName: '甲公司', summary: '申请调带宽时被限速', href: '/feedbacks' },
      { id: 'r2', ticketId: 'T-2', sourceLabel: '咨询', product: '弹性公网IP', customerName: '乙公司', summary: '咨询限速规则', href: '/feedbacks' },
    ],
    quotes: [
      { id: 'r1', recordId: 'r1', ticketId: 'T-1', text: '申请调带宽时被限速，影响业务', sourceLabel: '投诉' },
      { id: 'r2', recordId: 'r2', ticketId: 'T-2', text: '限速规则咨询无人解答', sourceLabel: '咨询' },
    ],
    visits: [],
    actions: [],
    toSupplement: ['系统内未见确立举措'],
    signalPack: {
      sample: { total: 12, negative: 5, productCount: 2, expectationRate: 0.2, expectationCount: 2, quoteCount: 2 },
      analysis: { scenarios: ['worsening'], keyCustomer: true, monthCounts: { '2026-05': 3, '2026-06': 4, '2026-07': 2, '2026-08': 3 }, recentAvg: 3, baselineAvg: 1 },
      dimensions: {
        problem: { total: 12, rows: [{ name: '带宽限速', count: 8 }, { name: '其他', count: 4 }], top: { name: '带宽限速', count: 8 }, second: { name: '其他', count: 4 }, headShare: 8 / 12, secondShare: 4 / 12, concentrated: true },
        journeyL2: { total: 12, rows: [{ name: '调整带宽', count: 7 }, { name: '其他', count: 5 }], top: { name: '调整带宽', count: 7 }, second: { name: '其他', count: 5 }, headShare: 7 / 12, secondShare: 5 / 12, concentrated: true },
      },
      quoteClusters: [{ key: '申请调带宽', count: 2, recordIds: ['r1', 'r2'] }],
      crossTabs: { problemByJourney: [{ a: '带宽限速', b: '调整带宽', count: 5 }] },
      inventory: { openCount: 1, doneCount: 0, stoppedCount: 0, open: [{ id: 'act-1', title: '带宽策略评估', status: 'in_progress' }] },
    },
    evidenceIds: ['r1', 'r2'],
    ...extras,
  }
}

function render(brief, extraProps = {}) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <TopicBriefView brief={brief} {...extraProps} />
    </MemoryRouter>,
  )
}

describe('TopicBriefView 金字塔三层渲染', () => {
  it('L1 决策层完整：P 级徽标、行动四格、hero 判断句、归因行、趋势对比条在初始 HTML', () => {
    const html = render(evidenceBrief())
    expect(html).toContain('P1')
    expect(html).toContain('排期处理')
    for (const cell of ['做什么', '谁来做', '多急', '怎么验证']) {
      expect(html).toContain(cell)
    }
    // hero 判断句（17px/500）与归因小字行
    expect(html).toContain('text-[17px] font-medium leading-relaxed')
    expect(html).toContain('弹性公网IP在调整带宽时遇到带宽限速')
    expect(html).toContain('归因线索：')
    // 指标分组 chips
    expect(html).toContain('规模 <b class="font-medium">12 条</b>')
    expect(html).toContain('近期月均 3.0 条')
    expect(html).toContain('基线月均 1.0 条')
    expect(html).toContain('近期约为基线的 3.0 倍')
    expect(html).toContain('在加重')
  })

  it('L3 证据层默认折叠：维度明细与信息源表不在初始 HTML，面板标题在', () => {
    const html = render(evidenceBrief())
    for (const panel of ['各维度明细', '全部用户原话', '旁证与缺口', '交叉核对', '依据与口径']) {
      expect(html).toContain(panel)
    }
    // 折叠态不渲染 children（SSR 下 antd Collapse 收起态丢弃 children）：
    // 第二条原话只进 L3 quotes 面板（第一条是 L2 代表原话，在初始 HTML 属设计行为）
    expect(html).not.toContain('限速规则咨询无人解答')
    expect(html).not.toContain('在反馈库查看全部')
    expect(html).not.toContain('<table')
    expect(html).not.toContain('ant-collapse-content')
  })

  it('L2 洞察层保留机制链条与其他可能原因正文（12-05 五段重写契约）', () => {
    const html = render(evidenceBrief())
    expect(html).toContain('客户在说什么')
    expect(html).toContain('为什么发生')
    expect(html).toContain('机制链条')
    expect(html).toContain('其他可能原因')
    expect(html).toContain('建议怎么办')
    expect(html).toContain('证据与数据')
  })

  it('P2 撤章契约：comparisons 不再独立成章，环比明细归位⑤compare 面板', () => {
    const html = render(evidenceBrief())
    // 「哪里不一样」章与 comparisons id 彻底消失
    expect(html).not.toContain('哪里不一样')
    expect(html).not.toContain('id="comparisons"')
    // 归位信号仍在：⑤ compare 面板标题（受控 Collapse 折叠态渲染标题）
    expect(html).toContain('环比与对比明细')
  })

  it('P2 正向：signalPack.comparisons 供数 → ①严重度行占比 + ⑤环比明细 + 导入尖峰打标', () => {
    const html = render(evidenceBrief({
      signalPack: {
        sample: { total: 12, negative: 5, productCount: 2, expectationRate: 0.2, expectationCount: 2, quoteCount: 2 },
        comparisons: {
          recentAvg: 3,
          topicRecentCount: 6,
          productBaseline: { sampleSize: 24, recentAvg: 1.2, recentCount: 24, sparse: false },
          monthOverMonth: [
            { month: '2026-08', prev: '2026-07', count: 3, delta: 1, importBatchArtifact: true },
            { month: '2026-09', prev: '2026-08', count: 2, delta: -1, importBatchArtifact: false },
          ],
          customerMix: { highValueCount: 2, highValueRate: 2 / 12, distinctCustomerCount: 2 },
          sourceResonance: { rows: [] },
        },
        analysis: { scenarios: ['worsening'], keyCustomer: true, monthCounts: { '2026-05': 3, '2026-06': 4, '2026-07': 2, '2026-08': 3 }, recentAvg: 3, baselineAvg: 1 },
        dimensions: {},
        quoteClusters: [],
        crossTabs: {},
        inventory: { openCount: 1, doneCount: 0, stoppedCount: 0, open: [] },
      },
    }))
    // ①严重度行：占比归位（6/(6+24)=20%）
    expect(html).toContain('占同产品')
    expect(html).toContain('20%')
    expect(html).toContain('环比与对比明细')
  })

  it('P3 正向：有 insight 时 AI 角标 + AI 结论 + 语义簇标签出现，无 insight 时规则形态', () => {
    // 有 insight：conclusion 覆盖判断行、AI 角标在、语义簇标签在
    const withInsight = render(evidenceBrief({
      analysis: {
        quantitative: {},
        whyHappened: {
          disclaimer: '本章是机制假设，不是已证实根因。',
          chain: [],
          hypotheses: {
            blocked: '',
            note: '以下为竞争假说。',
            items: [
              { id: 'hyp-problem', statement: '问题类型集中于限速。', support: '6/8', share: 0.75, counter: '', sourceIds: ['r1'] },
              { id: 'hyp-journeyL2', statement: '更可能发生在调整带宽路径上。', support: '5/8', share: 0.625, counter: '', sourceIds: ['r2'] },
            ],
          },
          crossTabs: [],
        },
        comparisons: null,
        insight: {
          conclusion: '带宽调整流程的限速策略与用户预期存在系统性落差',
          happenedNarrative: '',
          whyHappenedNarrative: '（假设）限速默认策略说明不足。',
          hypothesisOrder: ['hyp-journeyL2'],
          clusters: [{ label: '申请后未生效', quoteIds: ['r1', 'r2'] }],
          recDetails: {},
          llmApplied: true,
        },
      },
    }))
    expect(withInsight).toContain('AI 判断')
    expect(withInsight).toContain('带宽调整流程的限速策略与用户预期存在系统性落差')
    expect(withInsight).toContain('语义簇（AI 从原话归纳，标签仅概括不改变原文）')
    expect(withInsight).toContain('申请后未生效')
    expect(withInsight).toContain('AI 置首')
    // 无 insight（P1/P2 既有断言形态）：规则文案 + 无 AI 角标
    const withoutInsight = render(evidenceBrief())
    expect(withoutInsight).not.toContain('AI 判断')
    expect(withoutInsight).toContain('弹性公网IP在调整带宽时遇到带宽限速')
  })

  it('P2 sparse 基线：signalPack 稀疏基线 → ①占比行带「基线样本不足」提示', () => {
    const html = render(evidenceBrief({
      signalPack: {
        sample: { total: 12, negative: 5, productCount: 2, expectationRate: 0.2, expectationCount: 2, quoteCount: 2 },
        comparisons: {
          recentAvg: 3,
          topicRecentCount: 6,
          productBaseline: { sampleSize: 3, recentAvg: 0.5, recentCount: 3, sparse: true },
          monthOverMonth: [],
          customerMix: {},
          sourceResonance: { rows: [] },
        },
        analysis: { scenarios: [], keyCustomer: false, monthCounts: {}, recentAvg: 3, baselineAvg: 1 },
        dimensions: {},
        quoteClusters: [],
        crossTabs: {},
        inventory: { openCount: 0, doneCount: 0, stoppedCount: 0, open: [] },
      },
    }))
    expect(html).toContain('占同产品')
    expect(html).toContain('基线样本不足')
  })

  it('无 decision 的旧报告：提示按系统数据重算，不抛错', () => {
    const html = render({ topic: { title: '旧报告', type: 'common_issue' }, sources: [], quotes: [] })
    expect(html).toContain('旧版结构')
    expect(html).toContain('按系统数据重算')
  })

  it('证伪守卫：decision 字段全空的残缺报告——P 级文案兜底、不泄漏 undefined/NaN', () => {
    const html = render({
      topic: { title: '残缺报告', type: 'customer' },
      scope: { total: 0, countsBySource: {} },
      decision: { urgency: {}, action: {}, qualitative: {}, attribution: {}, metrics: {} },
      sources: [],
      quotes: [],
      signalPack: { sample: {}, dimensions: {}, analysis: {} },
    })
    expect(html).toContain('P2')
    expect(html).toContain('持续观察')
    expect(html).not.toContain('undefined')
    expect(html).not.toContain('NaN')
  })

  it('证伪守卫：recentAvg/baselineAvg 均为 0 的零均值边界——NaN 不泄漏、零基线提示在', () => {
    const html = render({
      topic: { title: '零均值', type: 'customer' },
      scope: { total: 3, countsBySource: {} },
      decision: {
        urgency: { level: 'P1', label: '排期处理', signals: [] },
        action: { what: '观察' },
        qualitative: { text: '有反馈', confidence: 'low' },
        attribution: { text: '线索不足', confidence: 'low' },
        metrics: { total: 3, negative: 0, negativeRate: 0, recentAvg: 0, baselineAvg: 0, monthCounts: { '2026-08': 3 } },
      },
      sources: [],
      quotes: [],
      signalPack: { sample: {}, dimensions: {}, analysis: {} },
    })
    expect(html).not.toContain('NaN')
    expect(html).toContain('基线月均为 0')
  })

  it('证伪守卫：quoteCluster count 与 quotes 断裂——不崩、代表话渲染、计数照实显示', () => {
    const html = render({
      topic: { title: '断簇', type: 'common_issue' },
      scope: { total: 3, countsBySource: {} },
      decision: {
        urgency: { level: 'P2', label: '持续观察', signals: [] },
        action: { what: '观察' },
        qualitative: { text: '线索', confidence: 'low' },
        attribution: { text: '线索不足', confidence: 'low' },
        metrics: { total: 3, negative: 0, negativeRate: 0, recentAvg: null, baselineAvg: null, monthCounts: {} },
      },
      sources: [],
      quotes: [{ id: 'r1', recordId: 'r1', ticketId: 'T-1', text: '唯一原话', sourceLabel: '投诉' }],
      signalPack: {
        sample: { total: 3 },
        dimensions: {},
        analysis: {},
        quoteClusters: [{ key: '断簇', count: 5, recordIds: ['r1'] }],
      },
    })
    expect(html).toContain('断簇 · 5 条')
    expect(html).toContain('唯一原话')
  })

  it('brief 为 null 时不渲染任何内容', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <TopicBriefView brief={null} />
      </MemoryRouter>,
    )
    // renderToStaticMarkup 对 return null 的组件输出空串
    expect(html).toBe('')
  })

  it('P1-⑥ 基线参考线：productBaseline 非稀疏 → ReferenceLine + 图注渲染；稀疏/缺失 → 不出现（SSR 测不了 recharts 内部，此条走真渲染图注 + 源码 marker 双断言）', () => {
    const analysisBase = { quantitative: {}, whyHappened: {} }
    const withBaseline = render(evidenceBrief({
      signalPack: {
        sample: { total: 12, negative: 5, productCount: 2, expectationRate: 0.2, expectationCount: 2, quoteCount: 2 },
        comparisons: {
          recentAvg: 3,
          topicRecentCount: 6,
          productBaseline: { sampleSize: 24, recentAvg: 1.2, recentCount: 24, sparse: false },
          monthOverMonth: [],
          customerMix: {},
          sourceResonance: { rows: [] },
        },
        analysis: { scenarios: [], keyCustomer: false, monthCounts: { '2026-05': 3, '2026-06': 4, '2026-07': 2, '2026-08': 3 }, recentAvg: 3, baselineAvg: 1 },
        dimensions: {},
        quoteClusters: [],
        crossTabs: {},
        inventory: { openCount: 0, doneCount: 0, stoppedCount: 0, open: [] },
      },
    }))
    // 图注是普通 DOM（非 recharts 内部），真渲染可断言（撤章后月度图在①结论卡）
    expect(withBaseline).toContain('虚线为同产品其他问题近期月均基线（样本 24 条）')
    const sparseBaseline = render(evidenceBrief({
      signalPack: {
        sample: { total: 12, negative: 5, productCount: 2, expectationRate: 0.2, expectationCount: 2, quoteCount: 2 },
        comparisons: {
          recentAvg: 3,
          topicRecentCount: 6,
          productBaseline: { sampleSize: 3, recentAvg: 0.5, recentCount: 3, sparse: true },
          monthOverMonth: [],
          customerMix: {},
          sourceResonance: { rows: [] },
        },
        analysis: { scenarios: [], keyCustomer: false, monthCounts: { '2026-05': 3, '2026-06': 4, '2026-07': 2, '2026-08': 3 }, recentAvg: 3, baselineAvg: 1 },
        dimensions: {},
        quoteClusters: [],
        crossTabs: {},
        inventory: { openCount: 0, doneCount: 0, stoppedCount: 0, open: [] },
      },
    }))
    expect(sparseBaseline).not.toContain('虚线为同产品其他问题')
    // ReferenceLine 挂载走源码 marker（recharts SSR 不渲染内部，同既有 Bar 无内部断言先例）
    const src = readFileSync(resolve(import.meta.dirname, 'TopicBriefView.jsx'), 'utf8')
    expect(src).toContain('<ReferenceLine')
    expect(src).toContain('y={signalPackComparisons.productBaseline.recentAvg}')
  })

  it('P1-⑤ 代表选取：簇内命中信息量关键词的引语优先呈现（不直取第一条）', () => {
    const html = render({
      topic: { title: '代表选取', type: 'common_issue' },
      scope: { total: 3, countsBySource: {} },
      decision: {
        urgency: { level: 'P2', label: '持续观察', signals: [] },
        action: { what: '观察' },
        qualitative: { text: '线索', confidence: 'low' },
        attribution: { text: '线索不足', confidence: 'low' },
        metrics: { total: 3, negative: 2, negativeRate: 2 / 3, recentAvg: null, baselineAvg: null, monthCounts: {} },
      },
      sources: [],
      quotes: [
        { id: 'r1', recordId: 'r1', ticketId: 'T-1', text: '正常使用中的普通描述', sourceLabel: '咨询' },
        { id: 'r2', recordId: 'r2', ticketId: 'T-2', text: '退订后配额未释放，问题一直未解决', sourceLabel: '投诉' },
      ],
      signalPack: {
        sample: { total: 3 },
        dimensions: {},
        analysis: {},
        quoteClusters: [{ key: '退订', count: 2, recordIds: ['r1', 'r2'] }],
      },
    })
    // 命中「未解决」的 r2 是代表；r1（第一条但无信息量）不出现在 L2 摘要
    expect(html).toContain('退订后配额未释放，问题一直未解决')
    expect(html).not.toContain('正常使用中的普通描述')
  })

  it('P0-① 口径卡：scopeExclusions 有差值 → 「已过滤满分无负面」徽章出现；无差值 → 不出现', () => {
    const withExclusions = render(evidenceBrief({
      scope: {
        periodLabel: '近9个月',
        total: 12,
        countsBySource: { complaint_ticket: 8, consultation_ticket: 4 },
        matchNote: '按产品/问题关键词匹配',
        scopeExclusions: { total: 500, kept: 12, excluded: 421 },
      },
    }))
    expect(withExclusions).toContain('已过滤满分无负面 421 条')
    const withoutExclusions = render(evidenceBrief())
    expect(withoutExclusions).not.toContain('已过滤满分无负面')
  })

  it('P0-② 打码：引语内手机号在渲染层被打码（13812345678 → 138****5678）', () => {
    const html = render({
      topic: { title: '打码', type: 'common_issue' },
      scope: { total: 2, countsBySource: {} },
      decision: {
        urgency: { level: 'P2', label: '持续观察', signals: [] },
        action: { what: '观察' },
        qualitative: { text: '线索', confidence: 'low' },
        attribution: { text: '线索不足', confidence: 'low' },
        metrics: { total: 2, negative: 1, negativeRate: 0.5, recentAvg: null, baselineAvg: null, monthCounts: {} },
      },
      sources: [],
      quotes: [{ id: 'r1', recordId: 'r1', ticketId: 'T-1', text: '联系不上客服，我的手机号 13812345678 一直没人回', sourceLabel: '投诉' }],
      signalPack: {
        sample: { total: 2 },
        dimensions: {},
        analysis: {},
        quoteClusters: [{ key: '客服', count: 1, recordIds: ['r1'] }],
      },
    })
    expect(html).toContain('138****5678')
    expect(html).not.toContain('13812345678')
  })

  it('P1-④ 本专题关注：assignments 渲染行动标签/责任人/验收；无 assignments → 空态提示；recommendations 摘要在', () => {
    const html = render(evidenceBrief({
      actionAssignments: undefined,
    }), { assignments: [
      { id: 'asg-1', title: '退订后配额未释放需主动清欠', actionType: 'defect_fix', owner: '张三', team: '云网络组', acceptance: '连续 2 个月新增为 0', createdAt: 't' },
    ] })
    expect(html).toContain('本专题关注')
    expect(html).toContain('缺陷修复')
    expect(html).toContain('退订后配额未释放需主动清欠')
    expect(html).toContain('责任人：张三')
    expect(html).toContain('验收：连续 2 个月新增为 0')
    // 系统建议摘要（evidenceBrief 无 recommendations → 只读区不渲染）
    const empty = render(evidenceBrief(), { assignments: [] })
    expect(empty).toContain('尚未指派关注项')
  })
})
