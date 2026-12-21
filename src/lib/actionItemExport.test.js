import { describe, expect, it, vi, beforeEach } from 'vitest'
import * as XLSX from 'xlsx'
import {
  ACTION_ITEM_LIST_HEADERS,
  ACTION_ITEM_STATS_HEADERS,
  buildActionItemListRows,
  buildActionItemStatsRows,
  buildActionItemsWorkbookBySource,
} from './actionItemExport.js'

/**
 * post_use 影响产品取数（修正⑤ 12-14 拍板「逐条拉 + 如实降级」）mock：
 * 必须先 mock apiClient（含 postUseActionClient 依赖链）再 import 被测模块。
 */
const apiFetchMock = vi.fn()
vi.mock('./apiClient.js', () => ({
  apiFetch: (...args) => apiFetchMock(...args),
}))
vi.mock('./postUseActionClient.js', async (importOriginal) => {
  const mod = /** @type {Record<string, unknown>} */ (await importOriginal())
  return {
    ...mod,
    listPostUseActionSources: vi.fn((actionId) => {
      if (actionId === 'fail-1') return Promise.reject(new Error('接口失败'))
      return Promise.resolve({
        traces: [{ id: 't1', product: '云专线' }],
        visits: [{ id: 'v1', productName: '弹性公网IP' }],
      })
    }),
  }
})

describe('actionItemExport', () => {
  beforeEach(() => {
    apiFetchMock.mockReset()
  })

  const sampleItems = [
    {
      id: 'a1',
      productKey: 'vpc',
      productName: 'VPC',
      content: '优化控制台',
      detail: '分阶段上线',
      status: 'in_progress',
      firstProposedAt: '2026-05-01',
      scheduleAt: '2026-08-01',
      painPointSnapshot: '找不到入口',
      problemTypeSnapshot: '产品功能',
      journeyL1Snapshot: '使用',
      linkedTicketIds: ['T-001', 'T-002'],
      linkedRequirementTicketIds: ['REQ-001'],
      requirementLinkMode: true,
      derivedScheduleAt: '2026-08-01',
      derivedStatus: 'in_progress',
      linkedDataSources: ['complaint_ticket'],
      updatedAt: '2026-05-01T10:00:00.000Z',
      updatedBy: { userId: 'u1', username: 'alice' },
    },
    {
      id: 'a2',
      productKey: 'eip',
      productName: 'EIP',
      content: '文档补充',
      status: 'pending_evaluation',
      firstProposedAt: '2026-05-02',
      scheduleAt: '',
      painPointSnapshot: '文档缺失',
      problemTypeSnapshot: '文档自助',
      journeyL1Snapshot: '了解',
      linkedTicketIds: ['T-003'],
      linkedDataSources: ['consultation_ticket'],
      createdAt: '2026-05-02T00:00:00.000Z',
      updatedAt: '2026-05-02T00:00:00.000Z',
    },
  ]

  it('buildActionItemStatsRows includes status columns and summary row', () => {
    const rows = buildActionItemStatsRows([
      {
        productKey: 'vpc',
        productName: 'VPC',
        counts: { pending_evaluation: 0, in_progress: 1, completed: 0, suspended: 0 },
        linkedFeedbackCounts: { pending_evaluation: 0, in_progress: 2, completed: 0, suspended: 0 },
        total: 1,
        linkedFeedbackTotal: 2,
      },
      {
        productKey: 'eip',
        productName: 'EIP',
        counts: { pending_evaluation: 1, in_progress: 0, completed: 0, suspended: 0 },
        linkedFeedbackCounts: { pending_evaluation: 1, in_progress: 0, completed: 0, suspended: 0 },
        total: 1,
        linkedFeedbackTotal: 1,
      },
    ])
    expect(Object.keys(rows[0])).toEqual(ACTION_ITEM_STATS_HEADERS)
    expect(rows.at(-1)).toMatchObject({
      '产品（落地对象）': '合计',
      待评估: 1,
      进行中: 1,
      '进行中(关联反馈)': 2,
      合计: 2,
      关联反馈合计: 3,
    })
  })

  it('STATS/LIST 表头对齐（12-14 拍板#9）：产品列更名 + 影响产品列位置 = 举措详情后、关联反馈(本周期)前', () => {
    expect(ACTION_ITEM_STATS_HEADERS[0]).toBe('产品（落地对象）')
    expect(ACTION_ITEM_LIST_HEADERS[0]).toBe('产品（落地对象）')
    expect(ACTION_ITEM_LIST_HEADERS).toContain('影响产品')
    const impactedIdx = ACTION_ITEM_LIST_HEADERS.indexOf('影响产品')
    expect(impactedIdx).toBeGreaterThan(ACTION_ITEM_LIST_HEADERS.indexOf('举措详情'))
    expect(impactedIdx).toBeLessThan(ACTION_ITEM_LIST_HEADERS.indexOf('关联反馈(本周期)'))
  })

  it('buildActionItemListRows resolves product name from catalog map', async () => {
    const productNameByKey = new Map([['eip', '弹性公网IP']])
    const { rows } = await buildActionItemListRows(
      [
        {
          ...sampleItems[1],
          productName: '弹性公网IP-移动IP',
        },
      ],
      null,
      undefined,
      productNameByKey,
    )
    expect(rows[0]['产品（落地对象）']).toBe('弹性公网IP')
  })

  it('buildActionItemListRows maps table columns and filters linked tickets by period', async () => {
    const periodSet = new Set(['T-001'])
    const { rows } = await buildActionItemListRows(sampleItems, periodSet)
    expect(Object.keys(rows[0])).toEqual(ACTION_ITEM_LIST_HEADERS)
    expect(rows[0]['关联反馈(本周期)']).toBe('未知月份: T-001')
    // 来源列输出档名（11-24 拍板）：无 source 默认 ticket 档；linkedDataSources 不再决定此列
    expect(rows[0].来源).toBe('投诉/咨询')
    expect(rows[0].举措详情).toBe('分阶段上线')
    expect(rows[0].需求工单).toBe('REQ-001')
    expect(rows[0].状态).toBe('进行中')
    expect(rows[0].最近更新人员).toBe('alice')
    expect(rows[0].最近更新时间).toMatch(/2026/)
    expect(rows[1]['关联反馈(本周期)']).toBe('')
    expect(rows[1].状态).toBe('待评估')
  })

  it('buildActionItemListRows 影响产品列（12-14 需求2）：ticket 档双读去重 + 周期截断 + api_patrol 恒 —', async () => {
    const periodSet = new Set(['T-001'])
    const feedbackByTicketId = new Map([
      ['T-001', { ticketId: 'T-001', product: '弹性公网IP' }],
      ['T-002', { ticketId: 'T-002', productName: '云主机' }],
    ])
    const { rows } = await buildActionItemListRows(
      [
        {
          ...sampleItems[0],
          source: 'ticket',
          linkedTicketIds: ['T-001', 'T-002', 'T-003'],
        },
        {
          ...sampleItems[1],
          source: 'api_patrol',
        },
      ],
      periodSet,
      feedbackByTicketId,
    )
    // 周期截断后工单侧只剩 T-001（修正①：与关联反馈列同 linkedInPeriod 口径）；
    // 12-21 跨档关联同步：再并入回访/溯源产品（mock 返回 云专线 + 弹性公网IP），同名「弹性公网IP」条数相加
    expect(rows[0].影响产品).toBe('弹性公网IP, 云专线')
    expect(rows[0]['关联反馈(本周期)']).toBe('未知月份: T-001')
    // api_patrol 恒 —
    expect(rows[1].影响产品).toBe('—')
  })

  it('buildActionItemListRows 影响产品列（12-21 跨档关联同步）：ticket/observation 档回访/溯源取数失败 → 如实降级写 — 并计数', async () => {
    const { rows, degradedImpactedCount } = await buildActionItemListRows(
      /** @type {import('../domain/actionItem.js').ActionItem[]} */ ([
        { ...sampleItems[0], id: 'fail-1', source: 'ticket', linkedTicketIds: [] },
        { ...sampleItems[1], id: 'fail-1', source: 'observation', linkedTicketIds: [] },
        { ...sampleItems[1], source: 'api_patrol' },
      ]),
      null,
    )
    expect(rows[0].影响产品).toBe('—')
    expect(rows[1].影响产品).toBe('—')
    expect(rows[2].影响产品).toBe('—')
    // api_patrol 不取数，不计降级
    expect(degradedImpactedCount).toBe(2)
  })

  it('buildActionItemListRows 影响产品列 post_use 档（修正⑤ 12-14 拍板：逐条拉 + 失败如实降级不静默）', async () => {
    const { rows, degradedImpactedCount } = await buildActionItemListRows(
      [
        { ...sampleItems[1], id: 'ok-1', source: 'post_use' },
        { ...sampleItems[1], id: 'fail-1', source: 'post_use' },
      ],
      null,
    )
    // 成功行：traces+visits 产品去重（同条数按名排序，与页面 cell 同 mock 数据源）
    expect(rows[0].影响产品).toBe('弹性公网IP, 云专线')
    // 失败行：— 且计数（禁静默）
    expect(rows[1].影响产品).toBe('—')
    expect(degradedImpactedCount).toBe(1)
  })

  it('buildActionItemListRows 影响产品列 post_use 档（12-21 口径统一）：被投诉工单关联后并入工单产品 + 回访/溯源产品', async () => {
    const feedbackByTicketId = /** @type {Map<string, import('./types.js').FeedbackRecord>} */ (new Map([
      ['T-003', { ticketId: 'T-003', product: '云主机' }],
    ]))
    const { rows, degradedImpactedCount } = await buildActionItemListRows(
      /** @type {import('../domain/actionItem.js').ActionItem[]} */ ([
        { ...sampleItems[1], id: 'ok-1', source: 'post_use', linkedTicketIds: ['T-003'] },
        { ...sampleItems[1], id: 'none-1', source: 'post_use', linkedTicketIds: [] },
      ]),
      null,
      feedbackByTicketId,
    )
    // ok-1：工单 T-003 的产品「云主机」+ mock 回访/溯源产品「云专线」「弹性公网IP」合并（按条数降序、同数按名排序）
    expect(rows[0].影响产品).toBe('弹性公网IP, 云主机, 云专线')
    // none-1：无工单关联时仅回访/溯源产品（与旧口径一致，不回归）
    expect(rows[1].影响产品).toBe('弹性公网IP, 云专线')
    expect(degradedImpactedCount).toBe(0)
  })

  it('buildActionItemListRows 来源列输出档名（source 单值映射，往返导入可识别）', async () => {
    const { rows } = await buildActionItemListRows(
      [
        { ...sampleItems[0], source: 'post_use' },
        { ...sampleItems[1], source: 'api_patrol' },
        { ...sampleItems[1], id: 'a3', source: 'observation' },
      ],
      null,
    )
    expect(rows[0].来源).toBe('用后即评')
    expect(rows[1].来源).toBe('API巡检')
    expect(rows[2].来源).toBe('留观问题')
  })

  it('buildActionItemListRows without period filter exports all linked tickets', async () => {
    const { rows } = await buildActionItemListRows(sampleItems, null)
    expect(rows[0]['关联反馈(本周期)']).toBe('未知月份: T-001; T-002')
  })

  it('buildActionItemListRows exports derived schedule and status for requirement-linked items', async () => {
    const { rows } = await buildActionItemListRows(
      [
        {
          ...sampleItems[0],
          requirementLinkMode: true,
          derivedScheduleAt: '2026-09-15',
          derivedStatus: 'in_progress',
          scheduleAt: '2026-08-01',
          status: 'pending_evaluation',
        },
      ],
      null,
    )
    expect(rows[0].排期时间).toBe('2026-09-15')
    expect(rows[0].状态).toBe('进行中')
    expect(rows[0].举措).toBe('优化控制台')
  })

  it('buildActionItemListRows exports 待同步 when requirement-linked without derived status', async () => {
    const { rows } = await buildActionItemListRows(
      [
        {
          ...sampleItems[0],
          requirementLinkMode: true,
          linkedRequirementTicketIds: ['REQ-001'],
          derivedStatus: undefined,
        },
      ],
      null,
    )
    expect(rows[0].状态).toBe('待同步')
  })

  it('buildActionItemsWorkbookBySource 按来源档分 sheet：首 sheet 全部总览，每档 统计+清单 一对，空档跳过，/ 替换为全角（11-24）', async () => {
    const { wb } = await buildActionItemsWorkbookBySource({
      items: [
        { ...sampleItems[0], source: 'ticket' },
        { ...sampleItems[1], source: 'api_patrol' },
        { ...sampleItems[1], id: 'a3', source: 'post_use' },
        // observation 无数据 → 该档不出 sheet
      ],
      periodTicketIdSet: null,
    })
    expect(wb.SheetNames).toEqual([
      '全部·分产品统计',
      '投诉／咨询·分产品统计',
      '投诉／咨询·举措清单',
      '用后即评·分产品统计',
      '用后即评·举措清单',
      'API巡检·分产品统计',
      'API巡检·举措清单',
    ])
    // 总览 sheet：跨来源聚合（合计 = 各档之和）
    const allStats = XLSX.utils.sheet_to_json(wb.Sheets['全部·分产品统计'])
    const summaryRow = allStats.find((r) => r['产品（落地对象）'] === '合计')
    expect(summaryRow.合计).toBe(3)
    // 各档清单 sheet 行数与该档条数一致（无跨档混入）
    const ticketList = XLSX.utils.sheet_to_json(wb.Sheets['投诉／咨询·举措清单'])
    expect(ticketList).toHaveLength(1)
    expect(ticketList[0].来源).toBe('投诉/咨询')
    const patrolList = XLSX.utils.sheet_to_json(wb.Sheets['API巡检·举措清单'])
    expect(patrolList).toHaveLength(1)
    expect(patrolList[0].来源).toBe('API巡检')
  })

  it('buildActionItemsWorkbookBySource 全空 items 仍出总览 sheet（占位行）', async () => {
    const { wb } = await buildActionItemsWorkbookBySource({ items: [], periodTicketIdSet: null })
    expect(wb.SheetNames).toEqual(['全部·分产品统计'])
    const allStats = XLSX.utils.sheet_to_json(wb.Sheets['全部·分产品统计'])
    // buildActionItemStatsRows 空输入的既有形态：单个「—」占位行（无合计行）
    expect(allStats).toHaveLength(1)
    expect(allStats[0]['产品（落地对象）']).toBe('—')
    expect(allStats[0].合计).toBe(0)
  })

  it('buildActionItemsWorkbookBySource 分产品统计关联反馈并入回访/溯源条数（12-21 与页面汇总图同口径）', async () => {
    // mock：任意非 fail-1 的 actionId → 1 溯源 + 1 回访 = 2 条；fail-1 → 取数失败（按 0 计）
    const exportItems = /** @type {import('../domain/actionItem.js').ActionItem[]} */ ([
      // ticket 档：1 单（周期内）+ 1 单（周期外）+ 2 条回访/溯源 → 进行中 3
      { ...sampleItems[0], source: 'ticket', linkedTicketIds: ['T-001', 'T-002'] },
      // observation 档：无工单 + 2 条回访/溯源 → 待评估 2
      { ...sampleItems[1], source: 'observation', linkedTicketIds: [] },
      // post_use 档：无工单 + 取数失败 → 0（不虚报）
      { ...sampleItems[1], id: 'fail-1', source: 'post_use', linkedTicketIds: [] },
      // api_patrol 档：恒 0
      { ...sampleItems[1], source: 'api_patrol', linkedTicketIds: [] },
    ])
    const { wb } = await buildActionItemsWorkbookBySource({
      items: exportItems,
      periodTicketIdSet: new Set(['T-001']),
    })
    const pick = (sheetName) => {
      const summary = XLSX.utils.sheet_to_json(wb.Sheets[sheetName]).find(
        (r) => r['产品（落地对象）'] === '合计',
      )
      return {
        inProgress: summary['进行中(关联反馈)'],
        pending: summary['待评估(关联反馈)'],
        total: summary.关联反馈合计,
      }
    }
    // 总览：ticket(3) + observation(2) + post_use(0，取数失败) + api_patrol(0)
    expect(pick('全部·分产品统计')).toEqual({ inProgress: 3, pending: 2, total: 5 })
    // 各档 sheet 只含本档
    expect(pick('投诉／咨询·分产品统计')).toEqual({ inProgress: 3, pending: 0, total: 3 })
    expect(pick('留观问题·分产品统计')).toEqual({ inProgress: 0, pending: 2, total: 2 })
    expect(pick('用后即评·分产品统计')).toEqual({ inProgress: 0, pending: 0, total: 0 })
    expect(pick('API巡检·分产品统计')).toEqual({ inProgress: 0, pending: 0, total: 0 })
  })
})
