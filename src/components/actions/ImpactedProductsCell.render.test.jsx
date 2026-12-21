import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ImpactedProductsCell, {
  buildImpactedProductsFromRecords,
  buildImpactedProductsFromPostUseItems,
} from './ImpactedProductsCell.jsx'

/**
 * 12-14 需求2「影响产品」cell 渲染三态：
 * 1) ticket 档单产品/多产品：产品名英文逗号直显，hover 气泡含每产品条数；
 * 2) 无关联反馈 → —；api_patrol 恒 —；
 * 3) 周期过滤窗口外工单（索引缺失）：SSR 首帧为「加载中…」不误显 —。
 *
 * 注：SSR 首帧不跑 useEffect（懒加载/接口消费是行为面，由 B2 缓存测试与真机覆盖）。
 */

/** 构造 ticket 档 props */
function ticketProps(overrides = {}) {
  return {
    record: { id: 'a1', productKey: 'vpc' },
    source: 'ticket',
    linkedTicketIds: ['T-001', 'T-002'],
    feedbackByTicketId: new Map([
      ['T-001', { ticketId: 'T-001', product: '弹性公网IP' }],
      ['T-002', { ticketId: 'T-002', productName: '云主机' }],
    ]),
    ...overrides,
  }
}

describe('ImpactedProductsCell rendering', () => {
  it('ticket 档：多产品英文逗号直显（11-07 双读：product 优先，productName 回退）', () => {
    const html = renderToStaticMarkup(<ImpactedProductsCell {...ticketProps()} />)
    expect(html).toContain('弹性公网IP, 云主机')
  })

  it('气泡内容与内联文本同源（B4 拍板#5：每产品条数）：聚合函数断言（antd Popover 弹层 hover 才挂载，SSR 不出弹层，视觉面真机验收）', () => {
    // 双读：T-001 product=弹性公网IP，T-002 无 product 回退 productName=云主机
    const products = buildImpactedProductsFromRecords([
      { ticketId: 'T-001', product: '弹性公网IP' },
      { ticketId: 'T-002', productName: '云主机' },
    ])
    expect(products).toEqual([
      { name: '弹性公网IP', count: 1 },
      { name: '云主机', count: 1 },
    ])
    // 同产品多单去重计数，按条数降序
    const counted = buildImpactedProductsFromRecords([
      { ticketId: 'T-001', product: '弹性公网IP' },
      { ticketId: 'T-002', product: 'VPC' },
      { ticketId: 'T-003', product: '弹性公网IP' },
    ])
    expect(counted).toEqual([
      { name: '弹性公网IP', count: 2 },
      { name: 'VPC', count: 1 },
    ])
  })

  it('post_use 档聚合：traces+visits 产品去重计数（与关联反馈 cell 同数据源）', () => {
    const products = buildImpactedProductsFromPostUseItems([
      { product: '云专线' },
      { productName: '弹性公网IP' },
      { product: '云专线' },
    ])
    expect(products).toEqual([
      { name: '云专线', count: 2 },
      { name: '弹性公网IP', count: 1 },
    ])
  })

  it('无关联反馈（ticket 档空工单集）→ —', () => {
    const html = renderToStaticMarkup(
      <ImpactedProductsCell {...ticketProps({ linkedTicketIds: [], feedbackByTicketId: new Map() })} />,
    )
    expect(html).toContain('—')
    expect(html).not.toContain('加载中')
  })

  it('api_patrol 档恒 —（巡检举措不挂工单）', () => {
    const html = renderToStaticMarkup(
      <ImpactedProductsCell {...ticketProps({ source: 'api_patrol' })} />,
    )
    expect(html).toContain('—')
    expect(html).not.toContain('加载中')
  })

  it('周期过滤窗口外工单（索引缺失、工单集非空）→ 加载中… 不误显 —', () => {
    // 周期截断后 linkedTicketIds 仍在（如 1 条），但 feedbackByTicketId 查不到 → 懒加载态
    const html = renderToStaticMarkup(
      <ImpactedProductsCell
        {...ticketProps({
          linkedTicketIds: ['T-999'],
          feedbackByTicketId: new Map(),
        })}
      />,
    )
    expect(html).toContain('加载中')
    expect(html).not.toContain('title="影响产品"')
  })

  it('observation 升级举措：纯评价类证据（无 ticketId）不进工单集 → 空集 — 与关联反馈列口径一致', () => {
    // observation 档在列表显示为投诉/咨询档（sources 合并视图），此处验证 source='observation' 空集
    const html = renderToStaticMarkup(
      <ImpactedProductsCell
        {...ticketProps({ source: 'observation', linkedTicketIds: [], feedbackByTicketId: new Map() })}
      />,
    )
    expect(html).toContain('—')
  })
})

describe('ImpactedProductsCell post_use 档（SSR 首帧 + 12-21 口径统一）', () => {
  beforeEach(() => {
    vi.mock('../../lib/postUseActionClient.js', () => ({
      listPostUseActionSources: vi.fn(() => Promise.resolve({ traces: [], visits: [] })),
      resetPostUseActionSourcesCache: vi.fn(),
    }))
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** 构造 post_use 档 props（字面量按类型断言，与 ticketProps 同约定） */
  function postUseProps(overrides = {}) {
    return /** @type {React.ComponentProps<typeof ImpactedProductsCell>} */ ({
      record: { id: 'a2', productKey: 'eip' },
      source: 'post_use',
      linkedTicketIds: [],
      postUseSources: null,
      ...overrides,
    })
  }
  /** 工单索引字面量 → FeedbackRecord 映射 */
  const ticketIndex = (entries) => /** @type {Map<string, import('../../lib/types.js').FeedbackRecord>} */ (new Map(entries))

  it('SSR 首帧不误显 —：批量数据未到（postUseSources === null）且尚无工单产品 → 加载态', () => {
    const html = renderToStaticMarkup(<ImpactedProductsCell {...postUseProps()} />)
    expect(html).toContain('加载中')
    expect(html).not.toContain('title="影响产品"')
  })

  it('12-21 口径统一：post_use 档被投诉工单关联后，影响产品并入工单产品（不阻塞首帧，不等批量数据）', () => {
    // 批量数据未到（null）但已有工单产品 → 直接显示工单产品，不被「加载中」挡住
    const html = renderToStaticMarkup(
      <ImpactedProductsCell
        {...postUseProps({
          linkedTicketIds: ['T-001', 'T-002'],
          feedbackByTicketId: ticketIndex([
            ['T-001', { ticketId: 'T-001', product: '弹性公网IP' }],
            ['T-002', { ticketId: 'T-002', product: '弹性公网IP' }],
          ]),
        })}
      />,
    )
    expect(html).toContain('弹性公网IP')
    expect(html).not.toContain('加载中')
  })

  it('12-21 口径统一：post_use 档影响产品 = 工单产品 + 回访/溯源产品合并（同名相加）', () => {
    const html = renderToStaticMarkup(
      <ImpactedProductsCell
        {...postUseProps({
          linkedTicketIds: ['T-001'],
          feedbackByTicketId: ticketIndex([['T-001', { ticketId: 'T-001', product: '弹性公网IP' }]]),
          postUseSources: {
            traces: [{ id: 't1', product: '云专线' }],
            visits: [{ id: 'v1', productName: '弹性公网IP' }],
          },
        })}
      />,
    )
    // 两种来源的产品都出现（弹性公网IP 来自工单 + 回访，云专线 来自溯源）
    expect(html).toContain('弹性公网IP')
    expect(html).toContain('云专线')
  })

  it('post_use 档无工单、无回访/溯源（批量已返回）→ —', () => {
    const html = renderToStaticMarkup(
      <ImpactedProductsCell {...postUseProps({ postUseSources: { traces: [], visits: [] } })} />,
    )
    expect(html).toContain('—')
    expect(html).not.toContain('加载中')
  })
})
