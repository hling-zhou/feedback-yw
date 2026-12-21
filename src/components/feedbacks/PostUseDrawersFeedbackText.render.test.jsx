// @vitest-environment jsdom
/**
 * 用后即评两抽屉客户反馈分段换行渲染测试（方案 1，批次 A2）。
 * 产品部溯源（PostUseJiraDrawer）与省代表回访（PostUseVisitDrawer）抽屉的
 * 「客户反馈 / 用户反馈原文」必须经 PostUseFeedbackText 渲染：
 * - 外层不再有「【原话】」前缀；
 * - 按段名换行（whitespace-pre-wrap 下 \n 即换行）。
 *
 * 形态沿用 PostUseDrawersCopyIcon.render.test.jsx：jsdom + createRoot + act，
 * antd Drawer 在 SSR 下 portal 不输出内容，必须 jsdom 真挂载断言 DOM。
 */
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Form } from 'antd'

vi.stubGlobal('fetch', vi.fn())
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
}
if (typeof window !== 'undefined' && !window.ResizeObserver) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  window.ResizeObserver = ResizeObserverStub
}

vi.mock('../../lib/postUseJiraClient.js', () => ({
  listAssignees: vi.fn(async () => ({ users: [] })),
}))
vi.mock('../../lib/postUseVisitClient.js', () => ({
  patchPostUseVisit: vi.fn(),
}))
vi.mock('../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { id: 'u1', name: '测试', role: 'admin' } }),
}))

const { default: PostUseJiraDrawer } = await import('../actions/PostUseJiraDrawer.jsx')
const { default: PostUseVisitDrawer } = await import('./PostUseVisitDrawer.jsx')

const WEB_TEXT = '7分以下分布：问卷A*6分*1次；反馈原因：功能有缺失（1）；【原话】页面加载太慢'
const WEB_TEXT_NO_QUOTE = '7分以下分布：问卷A*6分*1次；反馈原因：功能有缺失'

/** @param {React.ReactElement} element */
async function mountHtml(element) {
  document.body.innerHTML = ''
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(element)
  })
  const html = document.body.innerHTML
  root.unmount()
  container.remove()
  return html
}

/**
 * 取「客户反馈 / 用户反馈原文」那一行的内容单元格文本。
 * 走 DOM：antd Descriptions 把每行渲染为 <tr>，首个 th 是标签，其后 td 是内容；
 * 字符串截取会被行内 colspan 占位单元格干扰，不用。
 */
function feedbackCellText(html, label) {
  const doc = new DOMParser().parseFromString(`<table>${html}</table>`, 'text/html')
  const row = [...doc.querySelectorAll('th')].find((th) => th.textContent?.trim() === label)?.closest('tr')
  if (!row) throw new Error(`未找到标签行：${label}`)
  const cell = row.querySelector('td')
  return (cell?.textContent ?? '').trim()
}

function JiraDrawerHarness(props) {
  const [form] = Form.useForm()
  return <PostUseJiraDrawer {...props} form={form} />
}

const jiraProps = (customerFeedback) => ({
  item: { importMonth: '2026-12', customerName: '某集团客户', productName: '云网络', customerFeedback, status: '处理中' },
  open: true,
  onClose: () => {},
  canEdit: false,
  saving: false,
  onSave: () => {},
})

const visitProps = (userFeedbackText) => ({
  record: { id: 'v1', importMonth: '2026-12', customerName: '某集团客户', productName: '云联网', userFeedbackText },
  open: true,
  onClose: () => {},
  onSaved: () => {},
})

describe('用后即评两抽屉客户反馈分段换行', () => {
  it('溯源抽屉：有原话 → 三段各一行，外层无【原话】前缀', async () => {
    const html = await mountHtml(<JiraDrawerHarness {...jiraProps(WEB_TEXT)} />)
    const text = feedbackCellText(html, '客户反馈')
    expect(text.split('\n')).toEqual([
      '7分以下分布：问卷A*6分*1次',
      '反馈原因：功能有缺失（1）',
      '【原话】页面加载太慢',
    ])
    expect(html).not.toContain('【原话】7分以下分布')
  })

  it('溯源抽屉：无原话 → 两行，不显示【原话】行', async () => {
    const html = await mountHtml(<JiraDrawerHarness {...jiraProps(WEB_TEXT_NO_QUOTE)} />)
    const text = feedbackCellText(html, '客户反馈')
    expect(text.split('\n')).toHaveLength(2)
    expect(text).not.toContain('【原话】')
  })

  it('溯源抽屉：客户反馈为空 → 显示「—」', async () => {
    const html = await mountHtml(<JiraDrawerHarness {...jiraProps('')} />)
    expect(feedbackCellText(html, '客户反馈')).toBe('—')
  })

  it('回访抽屉：有原话 → 三段各一行，外层无【原话】前缀', async () => {
    const html = await mountHtml(<PostUseVisitDrawer {...visitProps(WEB_TEXT)} />)
    const text = feedbackCellText(html, '用户反馈原文')
    expect(text.split('\n')).toEqual([
      '7分以下分布：问卷A*6分*1次',
      '反馈原因：功能有缺失（1）',
      '【原话】页面加载太慢',
    ])
    expect(html).not.toContain('【原话】7分以下分布')
  })

  it('回访抽屉：无原话 → 两行，不显示【原话】行', async () => {
    const html = await mountHtml(<PostUseVisitDrawer {...visitProps(WEB_TEXT_NO_QUOTE)} />)
    const text = feedbackCellText(html, '用户反馈原文')
    expect(text.split('\n')).toHaveLength(2)
    expect(text).not.toContain('【原话】')
  })

  it('回访抽屉：投诉回访类五段各一行', async () => {
    const html = await mountHtml(
      <PostUseVisitDrawer {...visitProps('原工单编号：T-001；投诉整体服务评价：8；不满原因：处理周期长；客户请求内容：无法绑定弹性公网IP；问题原因：配置入口缺失')} />,
    )
    const text = feedbackCellText(html, '用户反馈原文')
    expect(text.split('\n')).toHaveLength(5)
  })
})

describe('两抽屉「相应投诉工单」行：有工单号即显示，不看 scoreSource（设计 §3.1）', () => {
  const jiraItem = (extra) => ({ importMonth: '2026-12', customerName: '某集团客户', productName: '云网络', customerFeedback: WEB_TEXT, status: '处理中', ...extra })
  const visitRecord = (extra) => ({ id: 'v1', importMonth: '2026-12', customerName: '某集团客户', productName: '云联网', userFeedbackText: WEB_TEXT, ...extra })

  it('溯源抽屉：有工单号、scoreSource 为空 → 显示工单号', async () => {
    const html = await mountHtml(<JiraDrawerHarness {...jiraProps(WEB_TEXT)} item={jiraItem({ originalTicketId: 'TS2026100100001' })} />)
    expect(feedbackCellText(html, '相应投诉工单')).toBe('TS2026100100001')
  })

  it('溯源抽屉：无工单号 → 不渲染该行', async () => {
    const html = await mountHtml(<JiraDrawerHarness {...jiraProps(WEB_TEXT)} item={jiraItem({ scoreSource: '投诉回访' })} />)
    expect(html).not.toContain('相应投诉工单')
  })

  it('回访抽屉：有工单号、scoreSource 为空 → 显示工单号', async () => {
    const html = await mountHtml(
      <PostUseVisitDrawer
        {...visitProps(WEB_TEXT)}
        record={visitRecord({ originalTicketId: 'TS2026100100002' })}
      />,
    )
    expect(feedbackCellText(html, '相应投诉工单')).toBe('TS2026100100002')
  })

  it('回访抽屉：无工单号 → 不渲染该行', async () => {
    const html = await mountHtml(
      <PostUseVisitDrawer
        {...visitProps(WEB_TEXT)}
        record={visitRecord({ scoreSource: '投诉回访' })}
      />,
    )
    expect(html).not.toContain('相应投诉工单')
  })
})
