/**
 * Wave0 T2.1 渲染守卫：两个报告触发页接线 tracedIndex 后必须仍可真渲染。
 * （改动点：TopicAnalysis.jsx startJobs / TopicReportDetail.jsx generating 轮询链
 * ——job 调用加了 tracedIndex 注入，本测试证明页面组件本身无渲染回归。）
 * 注意：本测试只证「可渲染 + 关键结构在」，tracedIndex 行为级验证在
 * generateJob.test.js（T2.1 三态用例）。
 */
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const mockNavigate = vi.fn()
const mockParams = { reportId: 'r-1' }

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom')
  return {
    ...actual,
    useNavigate: () => mockNavigate,
    useParams: () => mockParams,
  }
})

vi.mock('../context/InsightsContext.jsx', () => ({
  useInsights: () => ({ adapter: null, storageReady: false }),
}))
vi.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => ({ user: { id: 'u1', name: '测试', role: 'admin' } }),
}))
vi.mock('../context/FeedbackContext.jsx', () => ({
  useFeedbacks: () => ({ records: [] }),
}))
vi.mock('../hooks/useAppMessage.js', () => ({
  useAppMessage: () => ({ message: { error: () => {}, success: () => {} } }),
}))
const { default: TopicAnalysis } = await import('./TopicAnalysis.jsx')
const { default: TopicReportDetail } = await import('./TopicReportDetail.jsx')
const { MemoryRouter } = await import('react-router-dom')

describe('Wave0 T2.1 报告触发页真渲染守卫', () => {
  it('TopicAnalysis 渲染：页头 + 推荐/报告 Tabs 结构在', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(TopicAnalysis)))
    expect(html).toContain('专题分析')
    expect(html).toContain('Beta')
  })

  it('TopicReportDetail 渲染：报告骨架可渲染', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(TopicReportDetail)))
    expect(typeof html).toBe('string')
    expect(html.length).toBeGreaterThan(0)
  })
})

describe('Wave3 ② 双 tab 结构守卫（源码 marker——异步加载帧 SSR 拍不到，走结构断言）', () => {
  const readSource = async (relPath) => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    return readFileSync(resolve(import.meta.dirname, relPath), 'utf8')
  }

  it('reportV2Full 存在 → 双 tab（样本深读版/主题全量版）；缺省 → 单版本渲染', async () => {
    const src = await readSource('./TopicReportDetail.jsx')
    // 双 tab 判定与两个 tab label（设计文档 §4 拍板表）
    expect(src).toContain('reportV2Full?.conclusion')
    expect(src).toContain("'样本深读版'")
    expect(src).toContain("'主题全量版'")
    // 全量版渲染喂的是 reportV2.reportV2Full（嵌套产物），样本版喂 reportV2
    expect(src).toContain('reportV2={report.reportV2.reportV2Full}')
    expect(src).toContain('reportV2={report.reportV2}')
  })

  it('generateJob 双版本生成结构守卫：keywords 非空才二次调用 + 四态深读同款', async () => {
    const src = await readSource('../lib/topicAnalysis/generateJob.js')
    expect(src).toContain('keywordsMode: true')
    expect(src).toContain('reportV2.reportV2Full = fullVersion')
    expect(src).toContain("fullVersion.deepReadState = 'applied'")
    // 全量版失败不阻断样本版（报告不断供原则）
    expect(src).toContain('fullVersionError')
  })
})

describe('12-07 失效排后与失效标记守卫（源码 marker——数据驱动帧 SSR 拍不到）', () => {
  const readSource = async (relPath) => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    return readFileSync(resolve(import.meta.dirname, relPath), 'utf8')
  }

  it('报告列表：失效 LLM 报告整组沉底 + 失效 Tag 渲染接线在', async () => {
    const page = await readSource('./TopicAnalysis.jsx')
    // 排序接线：activeSourceIds 从当前缓存卡构造（cards 空态不传 = 全活跃，防误沉底）
    expect(page).toContain('sortTopicReportsForViewer(')
    expect(page).toContain('new Set(cards.map((card) => String(card.id || \'\')))')
    // 失效 Tag：llm: 前缀判定 + 标签文案
    expect(page).toContain("startsWith('llm:')")
    expect(page).toContain('来源推荐已失效')
  })

  it('排序纯函数契约：失效分组在最前键，custom 不参与判定', async () => {
    const src = await readSource('../lib/topicAnalysis/reportActors.js')
    expect(src).toContain("if (!sid.startsWith('llm:')) return false")
    expect(src).toContain('if (!activeSourceIds) return false')
    // 失效键在最前（aStale - bStale），我的优先与时间倒序保持既有语义
    expect(src).toContain('if (aStale !== bStale) return aStale - bStale')
  })
})
