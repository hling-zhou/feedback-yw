import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

/**
 * 提醒预览结果组件 · 真渲染冒烟（12-03 三层信息架构）。
 * preview 数据形态 = /api/reminders/preview 实际响应（routes/reminders.js map 字段一一对应）。
 */

const PREVIEW_WITH_OWNERS = {
  products: [
    {
      productKey: 'eip',
      productName: '弹性公网IP',
      total: 8,
      distribution: {
        complaintTickets: 2, consultationTotal: 1, internalTraces: 0, visitEvaluations: 0,
        pendingActions: 3, actionOverdue: 1, actionNear: 1, openTodos: 0, discussionPending: 2,
      },
      attentionRoles: ['产品经理'],
      owners: { productManager: [{ userId: 'u-1', username: 'pm01' }] },
      ownerEmails: ['pm01@example-corp.cn'],
    },
    {
      productKey: 'direct',
      productName: '专线产品',
      total: 5,
      distribution: {
        complaintTickets: 5, consultationTotal: 0, internalTraces: 0, visitEvaluations: 0,
        pendingActions: 0, actionOverdue: 0, actionNear: 0, openTodos: 0, discussionPending: 0,
      },
      attentionRoles: [],
      owners: {},
      ownerEmails: [],
    },
  ],
  recipientEmails: ['pm01@example-corp.cn'],
  recipientCount: 1,
  totalCount: 13,
  periodLabel: '2026-12',
  generatedAt: '2026-12-03T10:00:00.000Z',
}

async function renderResult(preview) {
  const mod = await import('./ReminderPreviewResult.jsx')
  return renderToStaticMarkup(React.createElement(mod.default, { preview }))
}

describe('ReminderPreviewResult 渲染（12-03 三层信息架构）', () => {
  it('① 统计卡：涵盖产品 / 待办总数 / 收件人数', async () => {
    const html = await renderResult(PREVIEW_WITH_OWNERS)
    expect(html).toContain('涵盖产品')
    expect(html).toContain('待办总数')
    expect(html).toContain('收件人')
    expect(html).toContain('>13<')
  })

  it('② 负责人警示行：未配置产品点名，已配置产品不进警示', async () => {
    const html = await renderResult(PREVIEW_WITH_OWNERS)
    expect(html).toContain('1 个产品有待办但未配置负责人')
    expect(html).toContain('专线产品')
    expect(html).toContain('无人定向接收')
    // 已配置的弹性公网IP 不出现在警示行的点名串里
    const alertText = html.match(/有待办但未配置负责人[\s\S]{0,200}/)?.[0] ?? ''
    expect(alertText).not.toContain('弹性公网IP')
  })

  it('③ 负责人列：已配置显示人数，未配置红色标签', async () => {
    const html = await renderResult(PREVIEW_WITH_OWNERS)
    expect(html).toContain('1 人配置')
    expect(html).toContain('未配置')
  })

  it('④ 收件人明细默认收起：折叠面板渲染但分组邮箱不在初始 HTML 中', async () => {
    const html = await renderResult(PREVIEW_WITH_OWNERS)
    expect(html).toContain('收件人明细（1 人，按产品分组）')
    // antd Collapse 收起态 SSR 不渲染 children——分组邮箱与红字不可见
    expect(html).not.toContain('pm01@example-corp.cn')
    expect(html).not.toContain('未配置负责人（无人定向接收）')
  })

  it('⑤ 全表汇总行：各类计数求和正确', async () => {
    const html = await renderResult(PREVIEW_WITH_OWNERS)
    expect(html).toContain('全表汇总：')
    expect(html).toContain('投诉 7')
    expect(html).toContain('待讨论 2')
    expect(html).toContain('举措 3')
  })

  it('⑥ 无待办产品：空态提示不渲染表格与警示行', async () => {
    const html = await renderResult({
      products: [],
      recipientEmails: [],
      recipientCount: 0,
      totalCount: 0,
      periodLabel: '2026-12',
      generatedAt: '2026-12-03T10:00:00.000Z',
    })
    expect(html).toContain('本周期无待办数据')
    expect(html).not.toContain('未配置负责人')
    expect(html).not.toContain('全表汇总')
  })
})
