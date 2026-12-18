import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p) =>
  fs.readFileSync(new URL(p, import.meta.url), 'utf8')

describe('Actions observation tab wiring', () => {
  const source = read('../Actions.jsx')

  it('registers observation tab between problem-reduction and generalization', () => {
    // 2026-11-04 tab 清单单源化：ACTIONS_TAB_ITEMS 唯一真源 + 派生白名单
    // （旧手写 rawTab === 'observation' 白名单链已删除，断言改为对齐单源实现）
    expect(source).toContain("key: 'observation'")
    expect(source).toContain("label: '留观问题'")
    expect(source.indexOf("key: 'problem-reduction'")).toBeLessThan(
      source.indexOf("key: 'observation'"),
    )
    expect(source.indexOf("key: 'observation'")).toBeLessThan(
      source.indexOf("key: 'generalization'"),
    )
  })

  it('embeds both list and match queue in the tab (via drawer host container)', () => {
    // 2026-11-02 接线收尾：留观 Tab 经 ObservationTabWithDrawer 容器渲染，
    // 由容器注入 onOpenRecord 并挂 FeedbackDrawer（工单号/评价原地可点）
    // 2026-11-04 单源化：容器共享实现收敛到 TicketDrawerHost（三级查找/FeedbackDrawer
    // 挂载唯一真源），WithDrawer 只剩签名适配
    expect(source).toContain('<ObservationTabWithDrawer />')
    const host = read('../ObservationTabWithDrawer.jsx')
    expect(host).toContain("import TicketDrawerHost from '../components/tickets/TicketDrawerHost.jsx'")
    expect(host).toContain('<TicketDrawerHost')
    expect(host).toContain('<ObservationTab onOpenRecord={(link) => void openRecord(link)} />')
    expect(host).toContain('<ObservationMatchQueue')
    expect(host).toContain('openRecordByPair(recordId, dataSourceType)')
    const shared = read('../../components/tickets/TicketDrawerHost.jsx')
    expect(shared).toContain('<FeedbackDrawer')
    expect(shared).toContain('useFeedbackDrawerSelection')
    expect(shared).toContain('setSelectedDirect')
  })

  it('renders stats card reusing the shared product-status chart (2026-11-04 统计可视化)', () => {
    const tab = read('ObservationTab.jsx')
    expect(tab).toContain("from '../../components/charts/ActionItemProductStatusChart.jsx'")
    expect(tab).toContain('getObservationIssueStats')
    expect(tab).toContain('OBSERVATION_ISSUE_CHART_COLORS')
    expect(tab).toContain('rateLabel="升级率"')
    expect(tab).toContain('countNoun="个留观问题"')
    const domain = read('../../domain/observationIssue.js')
    expect(domain).toContain('export const OBSERVATION_ISSUE_CHART_COLORS')
    const client = read('../../lib/observationClient.js')
    expect(client).toContain('export async function getObservationIssueStats')
  })
})

describe('FeedbackDrawer observation card wiring', () => {
  const source = read('../../components/FeedbackDrawer.jsx')

  it('renders ObservationCard before the meeting todo card in analysis section', () => {
    expect(source).toContain("import ObservationCard from './observation/ObservationCard.jsx'")
    const cardIdx = source.indexOf('<ObservationCard')
    expect(cardIdx).toBeGreaterThan(0)
    const todoIdx = source.indexOf('会议待办')
    expect(todoIdx).toBeGreaterThan(cardIdx)
  })

  it('passes record feedback and permission through', () => {
    expect(source).toContain('feedback={feedback}')
    expect(source).toContain('canEdit={canEdit}')
    expect(source).toContain("recordDataSource={isPostUseLibrary ? 'post_use_rating'")
  })
})

describe('ObservationTab structure', () => {
  const source = read('ObservationTab.jsx')

  it('list columns include counts split by source and status', () => {
    expect(source).toContain("dataIndex: 'occurrenceCount'")
    expect(source).toContain("dataIndex: 'ticketCount'")
    expect(source).toContain("dataIndex: 'ratingCount'")
    expect(source).toContain("dataIndex: 'status'")
  })

  it('list has keywords column after title with ellipsis tooltip (2026-12-17)', () => {
    const titleIdx = source.indexOf("title: '问题标题'")
    const keywordsIdx = source.indexOf("title: '关键词', key: 'keywords'")
    expect(titleIdx).toBeGreaterThan(-1)
    expect(keywordsIdx).toBeGreaterThan(titleIdx)
    // 关键词列在「出现」列之前
    expect(source.indexOf("title: '出现'")).toBeGreaterThan(keywordsIdx)
    // 超出省略 + 悬停气泡：复用 Typography.Text ellipsis 先例
    expect(source).toContain('ellipsis={{ tooltip: text }}')
    // 搜索覆盖标题、描述与关键词（2026-12-18 用户确认口径，12-17 曾改为只搜关键词后撤回）
    expect(source).toContain('placeholder="搜索问题标题、描述或关键词"')
  })

  it('detail drawer keywords use Select tags, not split-by-separator Input (2026-12-17)', () => {
    // 旧形态禁回潮：关键词不再是字符串 Input + 正则拆分
    expect(source).not.toContain("keywords.split(/[,，、")
    expect(source).toContain('mode="tags"')
    expect(source).toContain('keywords: [...(issue.payload?.keywords || [])]')
    expect(source).toContain('validateObservationKeywords')
    // 只读态渲染 Tag 列表
    expect(source).toContain('<Tag key={kw} className="!m-0">{kw}</Tag>')
  })

  it('two entries: expandable row + detail drawer', () => {
    expect(source).toContain('expandable=')
    expect(source).toContain('<AntDrawer')
  })

  it('evidence grouped by source in expanded row', () => {
    expect(source).toContain('工单证据')
    expect(source).toContain('评价证据')
    expect(source).toContain('待复核建议')
  })

  it('promote opens form modal aligned with add-action form (2026-12-10 改版)', () => {
    // 升级走 Modal 表单（不再是一键 Popconfirm）：问题只读预览 + 举措内容必填
    expect(source).toContain('title="升级为举措"')
    expect(source).toContain('openPromoteModal')
    expect(source).toContain('label="举措内容"')
    expect(source).toContain('问题（自动写入举措问题列')
    expect(source).toContain('ActionItemRequirementLinkFields')
    // 旧一键升级 Popconfirm 禁回潮（升级按钮不再包确认弹层）
    const promotePopconfirmIdx = source.indexOf('升级为正式举措？将创建待评估举措')
    expect(promotePopconfirmIdx).toBe(-1)
  })

  it('promoted rows: revert button shown, delete hidden (2026-12-10 需求)', () => {
    expect(source).toContain('handleRevertPromotion')
    expect(source).toContain("record.status === 'promoted'")
    // 删除按钮只在非 promoted 行渲染
    const deleteBtnBlock = source.slice(
      source.indexOf("canEdit && record.status !== 'promoted'"),
      source.indexOf('删除该留观问题及其全部关联证据'),
    )
    expect(deleteBtnBlock).toBeTruthy()
    expect(deleteBtnBlock).toContain('Popconfirm')
  })

  it('promote posts form payload via client (content required, title → problem column)', () => {
    const client = read('../../lib/observationClient.js')
    expect(client).toContain('promoteObservationIssue(issueId, payload)')
    expect(client).toContain('revertObservationPromotion')
    const tab = read('ObservationTab.jsx')
    expect(tab).toContain('promoteObservationIssue(promoteIssue.id, {')
    expect(tab).toContain("status: requirementLinkEnabled ? 'pending_evaluation' : values.status")
  })

  it('promote modal selects product with union scope options (12-15 D1 · 需求3)', () => {
    // 产品只读文本 → Select（并集口径单源 buildNewActionProductOptions），
    // 默认值=当前问题归属产品，原产品 secondary 旁注提示归档差异
    const tab = read('ObservationTab.jsx')
    expect(tab).toContain(
      "import { buildNewActionProductOptions } from '../../components/actions/EstablishedActionFields.jsx'",
    )
    expect(tab).toContain('name="productKey"')
    expect(tab).toContain('promoteProductOptions')
    expect(tab).toContain('productKey: issue?.productKey || undefined')
    expect(tab).toContain('原问题归属：')
    // 提交链带 productKey（服务端优先、缺省回退）
    expect(tab).toContain('productKey: values.productKey?.trim() || undefined')
    // 旧只读形态禁回潮（产品只读文本已替换为 Select）
    expect(tab).not.toContain("{promoteIssue?.productName || '—'}")
  })

  it('both lists expose product filter wired to query (2026-12-10 需求)', () => {
    // 列表：筛选器 + reload/导出组参
    const tab = read('ObservationTab.jsx')
    expect(tab).toContain('placeholder="产品"')
    expect(tab).toContain("setFilters((f) => ({ ...f, productKey: v || '' }))")
    expect(tab).toContain('productKey: filters.productKey || undefined')
    expect(tab).toContain('listProducts(feedbacks)')
    // 队列：筛选器 + reload 组参
    const queue = read('ObservationMatchQueue.jsx')
    expect(queue).toContain('placeholder="产品"')
    expect(queue).toContain("setProductKeyFilter(v || '')")
    expect(queue).toContain('productKey: productKeyFilter || undefined')
    expect(queue).toContain('listProducts(feedbacks)')
    // client 两查询都携参
    const client = read('../../lib/observationClient.js')
    expect(client).toContain("params.set('productKey', query.productKey)")
  })
})

describe('ObservationMatchQueue structure', () => {
  const source = read('ObservationMatchQueue.jsx')

  it('queue columns and three-way review actions', () => {
    expect(source).toContain("dataIndex: 'issueTitle'")
    expect(source).toContain("dataIndex: 'matchConfidence'")
    expect(source).toContain("dataIndex: 'matchReason'")
    expect(source).toContain('确认关联')
    expect(source).toContain('新建留观')
    expect(source).toContain('不纳入')
  })

  it('exposes pending count breakdown header', () => {
    expect(source).toContain('待处理')
  })
})
