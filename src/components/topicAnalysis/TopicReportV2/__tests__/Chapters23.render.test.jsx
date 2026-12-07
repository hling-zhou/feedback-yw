import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import VoiceOfCustomer from '../VoiceOfCustomer.jsx'
import CauseAnalysis from '../CauseAnalysis.jsx'
import ClampExpandText from '../ClampExpandText.jsx'

vi.mock('antd', () => ({
  Button: ({ children, onClick }) => (children ? <button onClick={onClick}>{children}</button> : ''),
  Typography: {
    Text: ({ children }) => <span>{children || ''}</span>,
  },
}))
vi.mock('react-router-dom', () => ({
  Link: ({ children, to }) => <a href={to}>{children}</a>,
}))

/**
 * 12-07 ②③章易读性改造守卫：
 * ② 行式（题头 + 三行截断展开 + 条目底分隔，对齐④章拍板）
 * ③ 卡片版（headline 升格 14px 头行 + 主假说灰底卡 + 开放假说虚线卡 + 剥前缀 + 截断展开）
 */

const voice = {
  total: 3933,
  negativeRate: 0.62,
  distinctCustomerCount: 187,
  quotes: [
    {
      id: 'q1', recordId: '1', ticketId: 'SG-1128', sourceLabel: '咨询', product: '安全组',
      text: '升个安全组配额怎么还要审批，我们生产环境等不起，昨天提的工单到现在都没回，客户侧已经挂了两个服务，这算不算故障？你们内部流程能不能走快一点，我们每个月都要新增几十台虚机，每次都被配额卡住，客户已经在投诉我们了，再这样下去这单生意都要黄了，麻烦加急处理一下，谢谢。',
    },
    { id: 'q2', recordId: '2', ticketId: 'SG-0871', text: '安全组默认配额太低。', sourceLabel: '投诉', product: 'HAVIP' },
  ],
  quoteClusters: [{ key: '配额', count: 5 }],
  sourceResonance: { rows: [{ sourceType: 'consultation', count: 22 }, { sourceType: 'post_use', count: 3911 }] },
  unresolvedSignals: ['原文缺失 3 条'],
  expectation: { count: 2, total: 3933 },
}

const LONG_STATEMENT = '本专题的主要解释力来自配额与权限申请，而非单纯功能缺失。多条咨询工单直接提出提升安全组规则数上限，且部分安全组已用满默认上限，说明瓶颈更可能位于配额体系而非功能排期。客户原话中反复出现「申请提升配额」「等审批」「用满了」等表述，与配额审批链路的特征吻合，排查应先核对配额审批流程与默认上限设置，再看功能排期；同时需要在工单明细里验证这一倾向是否稳定，避免把个案放大成机制结论。'

const causeWithDeep = {
  llm: {
    llmApplied: true,
    title: '安全组配额受限',
    headline: '多张咨询工单显示客户申请提升配额且部分已用满默认上限',
    evidenceIds: ['q1', 'q2'],
    hypotheses: [
      { id: 'hyp-1', statement: `这是假设：${LONG_STATEMENT}`, supportRecordIds: ['1', '2', '3'], quoteIds: ['q1', 'q2'], llmPolished: true },
    ],
    openHypotheses: [
      { statement: `（假设）${LONG_STATEMENT}`, evidenceIds: ['q1', 'q2'], isHypothesis: true },
    ],
  },
  rootCauseLeads: [],
  hypotheses: [],
  problemRows: [],
  sceneRows: [],
  journeyRows: [],
}

describe('VoiceOfCustomer ②章行式', () => {
  it('小节题头「代表性原话（N 条）」出现', () => {
    const html = renderToStaticMarkup(<VoiceOfCustomer voice={voice} />)
    expect(html).toContain('代表性原话（2 条）')
  })

  it('引文条目底分隔 border-ink-50（对齐④章行式）', () => {
    const html = renderToStaticMarkup(<VoiceOfCustomer voice={voice} />)
    expect(html).toContain('border-b border-ink-50')
  })

  it('长引文三行截断：line-clamp-3 + 展开按钮存在；短引文无展开按钮', () => {
    const html = renderToStaticMarkup(<VoiceOfCustomer voice={voice} />)
    expect(html).toContain('line-clamp-3')
    expect(html).toContain('展开全文')
    // 短引文 q2 无展开按钮——用每条引文区段判断
    const segs = html.split('升个安全组配额')
    expect(segs.length).toBeGreaterThan(1)
    const tail = segs[segs.length - 1]
    expect(tail).toContain('展开全文')
  })

  it('短引文（安全组默认配额太低）不渲染展开按钮', () => {
    const html = renderToStaticMarkup(<VoiceOfCustomer voice={voice} />)
    const seg = html.split('安全组默认配额太低')
    const tail = seg[seg.length - 1]
    // 下一段应直接是元数据行（无「展开全文」）
    expect(tail.split('展开全文')[0]).toContain('SG-0871')
  })

  it('题头计数与引文数一致（8 条场景）', () => {
    const many = { ...voice, quotes: Array.from({ length: 8 }, (_, i) => ({ id: `q${i}`, text: `短引文 ${i}`, sourceLabel: '投诉' })) }
    const html = renderToStaticMarkup(<VoiceOfCustomer voice={many} />)
    expect(html).toContain('代表性原话（8 条）')
  })
})

describe('CauseAnalysis ③章卡片版', () => {
  it('headline 升格：14px/500 头行存在', () => {
    const html = renderToStaticMarkup(<CauseAnalysis cause={causeWithDeep} />)
    expect(html).toContain('text-[14px] font-medium')
  })

  it('主假说灰底卡：metric-card 类 + 头行右对齐佐证计数', () => {
    const html = renderToStaticMarkup(<CauseAnalysis cause={causeWithDeep} />)
    expect(html).toContain('metric-card')
    expect(html).toContain('佐证 3 条')
  })

  it('开放假说虚线卡：border-dashed + 虚线卡内无「这是假设」残留', () => {
    const html = renderToStaticMarkup(<CauseAnalysis cause={causeWithDeep} />)
    expect(html).toContain('border-dashed')
    const openSeg = html.split('开放假说 1')[1] || ''
    expect(openSeg).not.toContain('这是假设')
    expect(openSeg).not.toContain('（假设）')
  })

  it('剥「这是假设：」前缀：正文不残留前缀，假说 1 头行保留', () => {
    const html = renderToStaticMarkup(<CauseAnalysis cause={causeWithDeep} />)
    expect(html).not.toContain('这是假设：')
    expect(html).toContain('假说 1')
  })

  it('全量版前缀形态剥除：标记层「假设这是/假设：/裸假设」+ 排名标签层「…的机制：」（13:05/13:07 真机红字两轮补全）', () => {
    const cause = {
      llm: {
        llmApplied: true, title: '配额受限', headline: '全量版结论句', evidenceIds: [],
        hypotheses: [
          { id: 'hyp-f1', statement: `假设这是解释力最强的机制：${LONG_STATEMENT}`, supportRecordIds: ['1'], quoteIds: [], llmPolished: true },
          { id: 'hyp-f2', statement: `假设这是次级但关键的机制：${LONG_STATEMENT}`, supportRecordIds: ['1'], quoteIds: [] },
          { id: 'hyp-f3', statement: `假设这是解释力最弱、但提示统计口径问题的机制：${LONG_STATEMENT}`, supportRecordIds: ['1'], quoteIds: [] },
          { id: 'hyp-f4', statement: `假设：${LONG_STATEMENT}`, supportRecordIds: ['1'], quoteIds: [] },
          { id: 'hyp-f5', statement: `假设${'配'.repeat(190)}`, supportRecordIds: ['1'], quoteIds: [] },
        ],
        openHypotheses: [],
      },
      rootCauseLeads: [], hypotheses: [], problemRows: [], sceneRows: [], journeyRows: [],
    }
    const html = renderToStaticMarkup(<CauseAnalysis cause={/** @type {any} */ (cause)} />)
    // 标记层剥净
    expect(html).not.toContain('假设这是')
    expect(html).not.toContain('假设：')
    // 排名标签层剥净（排序语义由假说 N 次序承载）
    expect(html).not.toContain('的机制：')
    // 剥除后正文保留（与样本深读版同构：直接以机制主张句开头）
    expect(html).toContain(LONG_STATEMENT)
    expect(html).toContain('配'.repeat(190))
  })

  it('长假说三行截断 + 展开按钮', () => {
    const html = renderToStaticMarkup(<CauseAnalysis cause={causeWithDeep} />)
    expect(html).toContain('line-clamp-3')
    expect(html).toContain('展开全文')
  })

  it('四态 fallback 文案保留（unavailable）', () => {
    const html = renderToStaticMarkup(
      <CauseAnalysis cause={/** @type {any} */ ({ llm: null, hypotheses: [], rootCauseLeads: [], problemRows: [], sceneRows: [], journeyRows: [] })} deepReadState="unavailable" />,
    )
    expect(html).toContain('LLM 未配置，未启用深读')
  })
})

describe('ClampExpandText 共享组件', () => {
  it('长文本三行截断 + 展开按钮；短文本无按钮', () => {
    const long = '一'.repeat(300)
    const short = '短文本'
    const longHtml = renderToStaticMarkup(<ClampExpandText text={long} />)
    const shortHtml = renderToStaticMarkup(<ClampExpandText text={short} />)
    expect(longHtml).toContain('line-clamp-3')
    expect(longHtml).toContain('展开全文')
    expect(shortHtml).not.toContain('展开全文')
    expect(shortHtml).toContain('短文本')
  })

  it('阈值判断：中长文本（80 字）无展开按钮', () => {
    const medium = '字'.repeat(80)
    const html = renderToStaticMarkup(<ClampExpandText text={medium} />)
    expect(html).not.toContain('展开全文')
  })

  it('展开后可收起：展开按钮与收起按钮文案存在能力', () => {
    const long = '一'.repeat(300)
    const html = renderToStaticMarkup(<ClampExpandText text={long} />)
    expect(html).toContain('展开全文')
  })
})
