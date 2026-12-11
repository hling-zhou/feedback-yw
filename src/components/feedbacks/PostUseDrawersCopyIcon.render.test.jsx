// @vitest-environment jsdom
/**
 * 用后即评两抽屉复制 icon 真渲染守卫（12-11）：
 * 产品部溯源（PostUseJiraDrawer）与省代表回访（PostUseVisitDrawer）
 * 抽屉基础信息区客户名称/登录账号名称字段旁必须渲染 ActionCopyIcon。
 *
 * 形态：jsdom + createRoot + act（VersionRefreshBanner.render.test.jsx 同款
 * 挂载方式）——antd Drawer 在 SSR 下 portal 不输出内容（实测 Warning），必须
 * jsdom 真挂载断言 DOM。复制 icon 12-10 曾无声下线 40+ 天无人知晓，本守卫
 * 同源锁定两抽屉的四个消费点；icon 点击复制行为本身归 ActionCopyIcon.test.jsx
 * 守卫，此处只断言消费点存在。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Form } from 'antd'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
// jsdom 无 window.matchMedia（antd responsiveObserver/Grid 需要）——标准垫片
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
// jsdom 无 ResizeObserver（antd Drawer/Tooltip 尺寸探测需要）——最小垫片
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
vi.mock('../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => true, user: { id: 'u1', name: '测试', role: 'admin' } }),
}))

const { default: PostUseJiraDrawer } = await import('../actions/PostUseJiraDrawer.jsx')
const { default: PostUseVisitDrawer } = await import('../feedbacks/PostUseVisitDrawer.jsx')

/** 挂载组件 → act flush → 取 innerHTML（antd Drawer portal 默认挂 document.body，须取 body 而非 container） */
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

/** Form.useForm 须在组件体内调用（hooks 规则）——harness 包装 */
function JiraDrawerHarness(props) {
  const [form] = Form.useForm()
  return <PostUseJiraDrawer {...props} form={form} />
}

const COUNT_COPY_ICONS = (html) => (html.match(/aria-label="复制"/g) || []).length

describe('用后即评两抽屉复制 icon 真渲染守卫', () => {
  beforeEach(() => { fetchMock.mockReset() })
  afterEach(() => { document.body.innerHTML = '' })

  it('产品部溯源抽屉：客户名称+登录账号名称两处 icon 渲染在 DOM', async () => {
    const item = {
      importMonth: '2026-12',
      customerName: '某集团客户',
      customerCode: 'C-001',
      loginAccountName: 'login-user-01',
      productName: '云网络',
      customerFeedback: '反馈原文',
      status: '处理中',
    }
    const html = await mountHtml(
      <JiraDrawerHarness item={item} open onClose={() => {}} canEdit={false} saving={false} onSave={() => {}} />,
    )
    expect(html).toContain('基础信息')
    expect(html).toContain('某集团客户')
    expect(html).toContain('login-user-01')
    // 三字段（客户名称/客户编码/登录账号名称）有值 → 恰好 3 个复制 icon
    expect(COUNT_COPY_ICONS(html)).toBe(3)
  })

  it('省代表回访抽屉：客户名称（groupName 回退链）+登录账号名称两处 icon 渲染在 DOM', async () => {
    const record = {
      importMonth: '2026-12',
      groupName: '某集团',
      customerCode: 'C-002',
      loginAccountName: 'login-user-02',
      productName: '云联网',
      visitResult: '回访结果文本',
    }
    const html = await mountHtml(<PostUseVisitDrawer record={record} open onClose={() => {}} onSaved={() => {}} />)
    expect(html).toContain('基础信息')
    expect(html).toContain('某集团')
    expect(COUNT_COPY_ICONS(html)).toBe(3)
  })

  it('空值形态：两抽屉字段全空 → 0 个 icon（空值自动不渲染，防复制空串死 icon）', async () => {
    const jiraHtml = await mountHtml(
      <JiraDrawerHarness item={{ importMonth: '2026-12', status: '待处理' }} open onClose={() => {}} canEdit={false} saving={false} onSave={() => {}} />,
    )
    expect(COUNT_COPY_ICONS(jiraHtml)).toBe(0)
    const visitHtml = await mountHtml(<PostUseVisitDrawer record={{ importMonth: '2026-12' }} open onClose={() => {}} onSaved={() => {}} />)
    expect(COUNT_COPY_ICONS(visitHtml)).toBe(0)
  })
})
