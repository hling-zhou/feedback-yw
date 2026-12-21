// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

// 只 mock 网络层，组件真实渲染——断言的是 DOM 产出而非源码文本
/** @type {import('vitest').Mock<(recordId: string) => Promise<unknown[]>>} */
const listObservationLinksByRecord = vi.fn(async (_recordId) => /** @type {unknown[]} */ ([]))
/** @type {import('vitest').Mock<(issueId: string, linkId: string) => Promise<unknown>>} */
const detachObservationLink = vi.fn(async (_issueId, _linkId) => ({ ok: true }))
vi.mock('../../lib/observationClient.js', () => ({
  listObservationLinksByRecord: (recordId) => listObservationLinksByRecord(recordId),
  reviewObservationMatch: vi.fn(),
  detachObservationLink: (issueId, linkId) => detachObservationLink(issueId, linkId),
}))

const { default: ObservationCard } = await import('./ObservationCard.jsx')

const mkLink = (overrides = {}) => ({
  id: 'link-1',
  issueId: '949e3e82-8f52-4f06-98da-44226ab1f182',
  recordId: 'rec-1',
  recordDataSource: 'consultation_ticket',
  ticketId: 'T-1',
  linkStatus: 'confirmed',
  linkSource: 'manual',
  matchConfidence: '',
  matchReason: '',
  matchedExcerpt: '',
  proposedAt: '',
  reviewedBy: 'admin',
  reviewedAt: '',
  createdAt: '2026-11-01T00:00:00.000Z',
  issueTitle: '',
  issueSummary: '',
  ...overrides,
})

/**
 * 真实挂载 → flush 异步 → 取 innerHTML。
 * @param {React.ComponentProps<typeof ObservationCard>} props
 * @returns {Promise<string>}
 */
async function renderCard(props) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(React.createElement(ObservationCard, props))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  const html = container.innerHTML
  root.unmount()
  return html
}

// 测试夹具：ObservationCard 只消费 id / product / productKey / ticketId，其余字段不参与渲染
const feedback = /** @type {import('../../lib/types.js').FeedbackRecord} */ (
  /** @type {unknown} */ ({
    id: 'rec-1',
    product: '弹性公网IP',
    productKey: 'EIP',
    ticketId: 'T-1',
  })
)

describe('ObservationCard 已关联条目显示问题描述（2026-12-17）', () => {
  it('renders issue title instead of issue-id hash', async () => {
    listObservationLinksByRecord.mockResolvedValueOnce([
      mkLink({ issueTitle: '资源操作申请：IP订购权限未开放', issueSummary: '客户提交订购申请时节点不在可选列表' }),
    ])
    const html = await renderCard({ feedback, canEdit: true, recordDataSource: 'consultation_ticket' })
    expect(html).toContain('资源操作申请：IP订购权限未开放')
    expect(html).toContain('客户提交订购申请时节点不在可选列表')
    // 旧形态禁回潮：hash 兜底文案
    expect(html).not.toContain('留观问题 949e3e82')
  })

  it('方案乙：描述完整展开，不截断、不省略', async () => {
    const longSummary = '客户在控制台提交云主机订购申请时，发现南京智算节点不在可选可用区列表中，提示该可用区暂不支持；客户经理线下确认该节点已开放，属于权限配置问题，需要开通白名单后重试。'
    listObservationLinksByRecord.mockResolvedValueOnce([
      mkLink({ issueTitle: '标题', issueSummary: longSummary }),
    ])
    const html = await renderCard({ feedback, canEdit: true, recordDataSource: 'consultation_ticket' })
    // 完整 100 字描述全部出现在 DOM 中
    expect(html).toContain(longSummary)
    // 不使用截断类名
    expect(html).not.toContain('truncate')
    expect(html).not.toContain('line-clamp')
  })

  it('标题与描述相同时只显示一行（纳入观察 / 转留观入口把二者填成同一段）', async () => {
    listObservationLinksByRecord.mockResolvedValueOnce([
      mkLink({ issueTitle: '控制台找不到退订入口', issueSummary: '控制台找不到退订入口' }),
    ])
    const html = await renderCard({ feedback, canEdit: true, recordDataSource: 'consultation_ticket' })
    const occurrences = html.split('控制台找不到退订入口').length - 1
    expect(occurrences).toBe(1)
  })

  it('removes the disabled 查看 button', async () => {
    listObservationLinksByRecord.mockResolvedValueOnce([
      mkLink({ issueTitle: '标题', issueSummary: '描述' }),
    ])
    const html = await renderCard({ feedback, canEdit: true, recordDataSource: 'consultation_ticket' })
    expect(html).not.toContain('查看')
    expect(html).not.toContain('留观问题 · 留观问题')
  })

  it('keeps 解除 action for editors', async () => {
    listObservationLinksByRecord.mockResolvedValueOnce([
      mkLink({ issueTitle: '标题', issueSummary: '描述' }),
    ])
    const html = await renderCard({ feedback, canEdit: true, recordDataSource: 'consultation_ticket' })
    expect(html).toContain('解除')
  })

  it('hides 解除 for read-only users', async () => {
    listObservationLinksByRecord.mockResolvedValueOnce([
      mkLink({ issueTitle: '标题', issueSummary: '描述' }),
    ])
    const html = await renderCard({ feedback, canEdit: false, recordDataSource: 'consultation_ticket' })
    expect(html).toContain('标题')
    expect(html).not.toContain('解除')
  })
})

describe('ObservationCard 解除关联（2026-12-17 真机复现修复）', () => {
  // 回归背景：onConfirm 曾写成 `() => void handleDetach(link)`，而 handleDetach 返回的是
  // withActing 包装出的「待调用函数」——只创建不调用，气泡关闭但请求从未发出。
  //
  // 测法说明：antd 6 弹层（Popconfirm 气泡）在 jsdom 下不渲染（11-04 实测，环境限制），
  // 无法走「点按钮→点气泡确认」的 DOM 路径。改为从已挂载组件树里取 Popconfirm 的
  // onConfirm 直接调用——精确命中回归点（onConfirm 是否真的执行解除），不依赖气泡 DOM。
  it('Popconfirm.onConfirm 被调用 → 真的调用 detachObservationLink(issueId, linkId)', async () => {
    detachObservationLink.mockClear()
    listObservationLinksByRecord.mockResolvedValue([mkLink({ issueTitle: '待解除的问题' })])
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(ObservationCard, { feedback, canEdit: true, recordDataSource: 'consultation_ticket' }))
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })

    // 「解除」按钮在容器内；沿 React fiber 向上找到 Popconfirm 节点，取其 onConfirm
    const trigger = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === '解除')
    expect(trigger).toBeTruthy()
    const fiberKey = Object.keys(trigger).find((k) => k.startsWith('__reactFiber$'))
    let fiber = /** @type {any} */ (trigger)[fiberKey]
    let onConfirm = null
    while (fiber) {
      const props = fiber.memoizedProps
      if (props && typeof props.onConfirm === 'function' && typeof props.title === 'string' && props.title.includes('解除')) {
        onConfirm = props.onConfirm
        break
      }
      fiber = fiber.return
    }
    expect(onConfirm).toBeTruthy()

    await act(async () => {
      onConfirm()
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })

    expect(detachObservationLink).toHaveBeenCalledTimes(1)
    expect(detachObservationLink).toHaveBeenCalledWith(
      '949e3e82-8f52-4f06-98da-44226ab1f182',
      'link-1',
    )
    root.unmount()
  })
})

describe('ObservationCard 「纳入观察」按钮按已关联状态显隐（2026-12-19 用户指令）', () => {
  // 口径：已确认关联 ≥1 条时不显示按钮（一条反馈同时只挂一个留观问题）；
  // 关联全部解除后按钮重新出现。疑似命中建议（pending_suggest）不算已关联。
  // 只数按钮元素：空态提示语「点『纳入观察』可关联…」也含按钮文案，按纯文字数会多算 1 次。
  /** @param {ParentNode} container */
  const countAttachButtons = (container) =>
    Array.from(container.querySelectorAll('button')).filter((b) => b.textContent.trim() === '纳入观察').length
  const renderAndCountButtons = async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(ObservationCard, { feedback, canEdit: true, recordDataSource: 'consultation_ticket' }))
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    const n = countAttachButtons(container)
    root.unmount()
    return n
  }

  it('无任何关联时显示按钮', async () => {
    listObservationLinksByRecord.mockResolvedValueOnce([])
    expect(await renderAndCountButtons()).toBe(1)
  })

  it('已有已确认关联时不显示按钮', async () => {
    listObservationLinksByRecord.mockResolvedValueOnce([
      mkLink({ issueTitle: '已关联的问题' }),
    ])
    expect(await renderAndCountButtons()).toBe(0)
  })

  it('只有疑似命中建议、尚无已确认关联时仍显示按钮', async () => {
    listObservationLinksByRecord.mockResolvedValueOnce([
      mkLink({ id: 'link-suggest', linkStatus: 'pending_suggest', matchConfidence: 'medium', matchedExcerpt: '疑似命中的片段' }),
    ])
    expect(await renderAndCountButtons()).toBe(1)
  })

  it('解除全部关联后按钮重新出现（真实走一次解除流程）', async () => {
    detachObservationLink.mockClear()
    // 首次加载 1 条已确认关联；解除后的重新加载返回空列表
    listObservationLinksByRecord.mockResolvedValueOnce([mkLink({ issueTitle: '将被解除的问题' })])
    listObservationLinksByRecord.mockResolvedValueOnce([])
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(ObservationCard, { feedback, canEdit: true, recordDataSource: 'consultation_ticket' }))
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    // 已关联 → 无按钮
    expect(countAttachButtons(container)).toBe(0)

    const trigger = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === '解除')
    expect(trigger).toBeTruthy()
    const fiberKey = Object.keys(trigger).find((k) => k.startsWith('__reactFiber$'))
    let fiber = /** @type {any} */ (trigger)[fiberKey]
    let onConfirm = null
    while (fiber) {
      const props = fiber.memoizedProps
      if (props && typeof props.onConfirm === 'function' && typeof props.title === 'string' && props.title.includes('解除')) {
        onConfirm = props.onConfirm
        break
      }
      fiber = fiber.return
    }
    expect(onConfirm).toBeTruthy()
    await act(async () => {
      onConfirm()
    })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })

    expect(detachObservationLink).toHaveBeenCalledTimes(1)
    // 解除 → reload → links 为空 → 按钮回来
    expect(countAttachButtons(container)).toBe(1)
    root.unmount()
  })
})
