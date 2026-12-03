import { describe, expect, it } from 'vitest'

const { renderReminderMail } = await import('./reminderMailRenderer.js')

// 真实数据形态：buildReminderData 产出的 product 结构（引擎 push 字段一一对应）。
function buildData(overrides = {}) {
  return {
    products: [
      {
        productKey: 'eip',
        productName: '弹性公网IP',
        categories: {
          complaintTickets: [],
          consultationSummary: { total: 0, sceneDistribution: {} },
          internalTraces: [],
          visitEvaluations: [],
          pendingActions: [],
          openTodos: [],
          discussionPending: [],
        },
        attentionRoles: [],
        owners: {},
        ...overrides,
      },
    ],
    recipientEmails: ['pm@example-corp.cn'],
    totalCount: 0,
    periodLabel: '2026-12',
    generatedAt: '2026-12-01T20:00:00.000Z',
  }
}

describe('renderReminderMail 平台名与收件人角色口径（12-03 拍板）', () => {
  it('正文/附件头部为「移动云 · 用户反馈分析平台」，全文不回潮「反馈洞察平台」', () => {
    const data = buildData()
    data.products[0].categories.complaintTickets = [
      { ticketId: 'T-2', customerName: 'x', productName: 'y', problemSummary: 'z', missingRoles: ['产品经理'], tagStatus: 'manual_review' },
    ]
    data.totalCount = 1
    const mail = renderReminderMail(data, new Map(), { publicAppUrl: 'https://example.workbuddy.cn' })
    expect(mail.bodyHtml).toContain('移动云 · 用户反馈分析平台')
    expect(mail.attachmentHtml).toContain('移动云 · 用户反馈分析平台')
    expect(mail.attachmentHtml).toContain('用户反馈分析平台</a>')
    expect(mail.bodyHtml).not.toContain('反馈洞察平台')
    expect(mail.attachmentHtml).not.toContain('反馈洞察平台')
  })

  it('收件人说明为四角色口径，不出现「测试」', () => {
    const data = buildData()
    data.products[0].categories.complaintTickets = [
      { ticketId: 'T-2', customerName: 'x', productName: 'y', problemSummary: 'z', missingRoles: ['产品经理'], tagStatus: 'manual_review' },
    ]
    data.totalCount = 1
    const mail = renderReminderMail(data, new Map(), { publicAppUrl: 'https://example.workbuddy.cn' })
    expect(mail.bodyHtml).toContain('PM / 设计师 / 运维三线 / 运营 负责人')
    expect(mail.bodyHtml).not.toContain('运营 / 测试')
  })
})

describe('renderReminderMail 待讨论工单（11-25 三态标记）', () => {
  it('正文分布行出现「待讨论工单 N」且总数计入', () => {
    const data = buildData()
    data.products[0].categories.discussionPending = [
      {
        ticketId: 'T-1001',
        sourceType: 'complaint_ticket',
        sourceLabel: '投诉工单',
        customerName: '某某公司',
        productName: '弹性公网IP',
        problemSummary: '带宽升级后丢包',
      },
    ]
    data.totalCount = 1
    const mail = renderReminderMail(data, new Map(), { publicAppUrl: 'https://example.workbuddy.cn' })
    expect(mail.bodyHtml).toContain('待讨论工单 1')
    expect(mail.attachmentHtml).toContain('待讨论工单')
    // 附件 section 表头四列
    expect(mail.attachmentHtml).toContain('工单号')
    expect(mail.attachmentHtml).toContain('T-1001')
    expect(mail.attachmentHtml).toContain('投诉工单')
  })

  it('无待讨论工单时不渲染该 section（不出现空区块）', () => {
    const data = buildData()
    data.products[0].categories.complaintTickets = [
      { ticketId: 'T-2', customerName: 'x', productName: 'y', problemSummary: 'z', missingRoles: ['产品经理'], tagStatus: 'manual_review' },
    ]
    data.totalCount = 1
    const mail = renderReminderMail(data, new Map(), { publicAppUrl: 'https://example.workbuddy.cn' })
    expect(mail.bodyHtml).not.toContain('待讨论工单')
    expect(mail.attachmentHtml).not.toContain('人工标记待跟进')
  })
})

describe('renderReminderMail 举措来源档位（11-24 起四档）', () => {
  const baseAction = {
    id: 'a1',
    content: '优化带宽升级流程',
    status: 'in_progress',
    statusLabel: '进行中',
    source: 'ticket',
    sourceLabel: '投诉/咨询',
    scheduleAt: '2026-12-15',
    firstProposedAt: '2026-11-20',
    overdue: false,
    near: true,
  }

  it('附件举措表新增「来源」列，ticket 档显示「投诉/咨询」', () => {
    const data = buildData()
    data.products[0].categories.pendingActions = [baseAction]
    data.totalCount = 1
    const mail = renderReminderMail(data, new Map(), { publicAppUrl: 'https://example.workbuddy.cn' })
    expect(mail.attachmentHtml).toContain('<th style="width:70px">来源</th>')
    expect(mail.attachmentHtml).toContain('投诉/咨询')
  })

  it('api_patrol 档来源显示「API巡检」，正文分布行括号补注非 ticket 来源', () => {
    const data = buildData()
    data.products[0].categories.pendingActions = [
      { ...baseAction, source: 'api_patrol', sourceLabel: 'API巡检' },
    ]
    data.totalCount = 1
    const mail = renderReminderMail(data, new Map(), { publicAppUrl: 'https://example.workbuddy.cn' })
    expect(mail.attachmentHtml).toContain('API巡检')
    // 正文分布行：未完成举措 1（API巡检1）
    expect(mail.bodyHtml).toContain('未完成举措 1')
    expect(mail.bodyHtml).toContain('API巡检1')
  })

  it('全 ticket 档时正文分布行不出现来源补注括号', () => {
    const data = buildData()
    data.products[0].categories.pendingActions = [baseAction]
    data.totalCount = 1
    const mail = renderReminderMail(data, new Map(), { publicAppUrl: 'https://example.workbuddy.cn' })
    expect(mail.bodyHtml).toContain('未完成举措 1')
    // ticket 档不补注——正文不应出现「（API巡检」或「（用后即评」形态
    expect(mail.bodyHtml).not.toContain('（API巡检')
    expect(mail.bodyHtml).not.toContain('（用后即评')
  })
})
