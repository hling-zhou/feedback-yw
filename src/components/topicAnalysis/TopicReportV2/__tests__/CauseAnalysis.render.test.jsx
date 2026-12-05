import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import CauseAnalysis from '../CauseAnalysis.jsx'

vi.mock('antd', () => ({
  Button: ({ children }) => (children ? <button>{children}</button> : ''),
  Typography: {
    Text: ({ children }) => <span>{children || ''}</span>,
  },
}))

/**
 * ③章渲染守卫：不造假兜底是 P0 断言——LLM 缺席时页面必须出现
 * 「机制深读未启用」如实标注，且禁模板句（禁「我们正在努力」类空话）。
 */

const ruleHypotheses = [
  {
    id: 'hyp-1', key: '带宽限速', count: 6, statement: '带宽限速 相关记录 6 条',
    supportRecordIds: ['1', '2', '3'], quoteIds: ['q1'],
    sceneCounts: {}, journeyCounts: {}, llmPolished: false,
  },
]
const rootCauseLeads = [{ name: '带宽策略配置未生效', count: 3 }]

describe('CauseAnalysis ③章渲染', () => {
  it('LLM 深读态：headline + 排序假说 + LLM 改写徽标', () => {
    const cause = {
      llm: {
        title: '弹性公网IP 带宽限速问题',
        headline: '带宽升级后依然限速是主要痛点',
        evidenceIds: ['q1'],
        llmApplied: true,
        hypotheses: [
          { ...ruleHypotheses[0], statement: '带宽策略配置未即时生效，客户升级后体感无变化', llmPolished: true },
        ],
      },
      rootCauseLeads,
      hypotheses: ruleHypotheses,
      problemRows: [], sceneRows: [], journeyRows: [],
    }
    const html = renderToStaticMarkup(<CauseAnalysis cause={cause} />)
    expect(html).toContain('③ 为什么发生')
    expect(html).toContain('带宽升级后依然限速是主要痛点')
    expect(html).toContain('带宽策略配置未即时生效')
    expect(html).toContain('LLM 改写')
    // 深读态披露：LLM 产物 + 规则可复算
    expect(html).toContain('佐证记录与计数来自规则层')
  })

  it('不造假兜底：LLM 缺席如实标注 + 线索直列 + 禁模板句', () => {
    const cause = { llm: null, rootCauseLeads, hypotheses: ruleHypotheses, problemRows: [], sceneRows: [], journeyRows: [] }
    const html = renderToStaticMarkup(<CauseAnalysis cause={cause} />)
    expect(html).toContain('机制深读未启用')
    expect(html).toContain('规则层线索直列')
    expect(html).toContain('带宽策略配置未生效')
    // 禁模板句：不出现空洞安慰话术
    expect(html).not.toContain('我们正在')
    expect(html).not.toContain('敬请期待')
    expect(html).not.toContain('即将上线')
  })

  it('规则假说零条 + 根因线索零条 → 如实空态', () => {
    const cause = { llm: null, rootCauseLeads: [], hypotheses: [], problemRows: [], sceneRows: [], journeyRows: [] }
    const html = renderToStaticMarkup(<CauseAnalysis cause={cause} />)
    expect(html).toContain('当前样本未聚合出候选机制')
  })

  it('假说行带佐证计数（数字来自规则层可复算）', () => {
    const cause = { llm: null, rootCauseLeads: [], hypotheses: ruleHypotheses, problemRows: [], sceneRows: [], journeyRows: [] }
    const html = renderToStaticMarkup(<CauseAnalysis cause={cause} />)
    expect(html).toContain('佐证 3 条记录')
    expect(html).toContain('原话 1 条')
  })
})
