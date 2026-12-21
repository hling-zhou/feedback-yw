/**
 * 两个抽屉挂载来源记录展开列表（2026-12-19 设计 §3.2，批次 E4）。
 * 真渲染（renderToStaticMarkup，node 环境；effect 不执行，故不会发出网络请求）：
 *   ① 溯源抽屉：有 sourceRecordIds → 渲染「来源记录」折叠面板；存量（无该字段）→ 空态提示；
 *      客户反馈首行带来源标签（读 item.sourceType）
 *   ② 回访抽屉：同上；来源标签在分组未加载时按 originalTicketId / scoreSource 回退
 * 挂载位置（2026-12-21 用户拍板）：不占基础信息描述列表的行，挂在列表下方、仍隶属「基础信息」板块，默认收起。
 */
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { Form } from 'antd'
import PostUseJiraDrawer from '../actions/PostUseJiraDrawer.jsx'
import PostUseVisitDrawer from './PostUseVisitDrawer.jsx'

/** 溯源抽屉的 form 实例由宿主用 Form.useForm() 创建后传入；SSR 下也用真实实例，避免 antd Form 读内部字段报错 */
function JiraDrawerWithForm(props) {
  const [form] = Form.useForm()
  return <PostUseJiraDrawer {...props} form={form} />
}

vi.mock('antd', async (importOriginal) => {
  const actual = /** @type {any} */ (await importOriginal())
  // antd Drawer 走 Portal + effect，SSR 输出为空；换成直通容器，其余组件保持真渲染
  const Drawer = ({ children }) => children
  return { ...actual, Drawer }
})
vi.mock('../../lib/postUseJiraClient.js', () => ({ listAssignees: vi.fn() }))
vi.mock('../../lib/postUseVisitClient.js', () => ({ patchPostUseVisit: vi.fn() }))
vi.mock('../../lib/postUseSourceRecordClient.js', () => ({ resolvePostUseSourceRecords: vi.fn() }))
vi.mock('../../context/AuthContext.jsx', () => ({
  useAuth: () => ({ can: () => false, user: null }),
  usePermission: () => false,
}))

const text = (html) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')

/**
 * 来源记录面板的位置断言（两抽屉共用）：
 *   ① 不占描述列表的行——列表里没有「来源记录」这个标签；
 *   ② 挂在描述列表之后——第一个折叠面板出现在第一个描述列表表格结束之后。
 */
function expectSourceListBelowDescriptions(html) {
  const labels = [...html.matchAll(/ant-descriptions-item-label[^>]*>(.*?)<\/th>/g)].map((m) => m[1])
  expect(labels.some((label) => label.includes('来源记录'))).toBe(false)
  const tableEnd = html.indexOf('</table>')
  const collapseStart = html.indexOf('ant-collapse')
  expect(tableEnd).toBeGreaterThan(-1)
  expect(collapseStart).toBeGreaterThan(tableEnd)
}

describe('PostUseJiraDrawer 挂载来源记录列表（E4）', () => {
  const baseItem = {
    id: 'jira-1', itemKey: 'q:C1:云监控:2026-10', status: '处理中',
    customerName: '客户甲', customerCode: 'C1', productName: '云监控',
    customerFeedback: '反馈原因：页面卡顿',
    actions: [],
  }

  it('有 sourceRecordIds → 渲染「来源记录」折叠面板头，挂在描述列表下方（不占列表行）', () => {
    const html = renderToStaticMarkup(createElement(JiraDrawerWithForm, {
      item: { ...baseItem, sourceType: 'questionnaire', sourceRecordIds: ['r1', 'r2'] },
      open: true, onClose: () => {}, canEdit: false, saving: false, onSave: () => {},
    }))
    expect(text(html)).toContain('来源记录')
    expect(html).toContain('ant-collapse')
    expect(text(html)).toContain('2 条')
    expectSourceListBelowDescriptions(html)
  })

  it('存量记录（无 sourceRecordIds）→ 显示「该记录没有来源记录信息」', () => {
    const html = renderToStaticMarkup(createElement(JiraDrawerWithForm, {
      item: { ...baseItem, sourceType: 'questionnaire' }, open: true, onClose: () => {}, canEdit: false, saving: false, onSave: () => {},
    }))
    expect(html).toContain('该记录没有来源记录信息')
    expect(html).not.toContain('ant-collapse')
  })

  it('客户反馈首行带来源标签：questionnaire → 官网评分类；callback_non_ten → 投诉回访非10分', () => {
    const render = (sourceType) => text(renderToStaticMarkup(createElement(JiraDrawerWithForm, {
      item: { ...baseItem, sourceType }, open: true, onClose: () => {}, canEdit: false, saving: false, onSave: () => {},
    })))
    expect(render('questionnaire')).toContain('官网评分类')
    expect(render('callback_non_ten')).toContain('投诉回访非10分')
    expect(render('sms')).toContain('短信渠道')
    // 来源类型未知 → 不加标签
    expect(render('')).not.toContain('官网评分类')
  })
})

describe('PostUseVisitDrawer 挂载来源记录列表（E4）', () => {
  const baseRecord = {
    id: 'visit-1', visitMonth: '2026-10', importMonth: '2026-10', productName: '云监控',
    customerName: '客户甲', customerCode: 'C1', feedbackSummary: '', ratingText: '3分', userInfo: '', visitResult: '',
    userFeedbackText: '反馈原因：太贵', updatedAt: '2026-10-08T00:00:00.000Z',
  }

  it('有 sourceRecordIds → 渲染「来源记录」折叠面板头，挂在描述列表下方（不占列表行）', () => {
    const html = renderToStaticMarkup(createElement(PostUseVisitDrawer, /** @type {any} */ ({
      record: { ...baseRecord, sourceRecordIds: ['r1'] }, open: true, onClose: () => {},
    })))
    expect(text(html)).toContain('来源记录')
    expect(html).toContain('ant-collapse')
    expectSourceListBelowDescriptions(html)
  })

  it('存量记录（无 sourceRecordIds）→ 显示空态提示，不渲染面板', () => {
    const html = renderToStaticMarkup(createElement(PostUseVisitDrawer, /** @type {any} */ ({ record: baseRecord, open: true, onClose: () => {} })))
    expect(html).toContain('该记录没有来源记录信息')
    expect(html).not.toContain('ant-collapse')
  })

  it('来源标签在分组未加载时回退：originalTicketId 非空 → 投诉回访非10分；否则读 scoreSource', () => {
    const render = (record) => text(renderToStaticMarkup(createElement(PostUseVisitDrawer, /** @type {any} */ ({ record: { ...baseRecord, ...record }, open: true, onClose: () => {} }))))
    expect(render({ originalTicketId: 'GD-1' })).toContain('投诉回访非10分')
    expect(render({ scoreSource: '短信评分' })).toContain('短信渠道')
    expect(render({ scoreSource: '控制台评分' })).toContain('官网评分类')
    expect(render({})).not.toContain('官网评分类')
    expect(render({})).not.toContain('短信渠道')
    expect(render({})).not.toContain('投诉回访非10分')
  })
})
