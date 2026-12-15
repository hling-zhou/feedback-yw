import { describe, expect, it } from 'vitest'
import {
  actionItemFiltersToListQuery,
  buildActionItemProductFilterOptions,
  clearActionItemFilterKey,
  countActiveActionItemFilters,
  createEmptyActionItemFilters,
  formatActionItemFilterChipLabel,
  listActiveActionItemFilterChipKeys,
} from './actionItemFilterModel.js'
import {
  buildActionItemFilterPatchFromDraft,
  getActionItemFilterEditorKind,
  isActionItemFilterDraftValid,
  readActionItemFilterDraftValue,
} from './actionItemFilterEditors.js'

describe('actionItemFilterModel', () => {
  it('lists active chip keys and formats labels', () => {
    // 12-15 需求6：新键 impactedProductName 加入后，statuses 字面量需显式 ActionItemStatus[] 标注
    const values = /** @type {import('./actionItemFilterModel.js').ActionItemFilterValues} */ ({
      ...createEmptyActionItemFilters(),
      productKeys: ['vpc', 'eip'],
      statuses: /** @type {import('./actionItemFilterModel.js').ActionItemStatus[]} */ (['pending_evaluation']),
      ticketId: 'T-001',
      problemType: '故障',
      journeyL1: '使用',
    })
    // 「数据来源」筛选项已删（11-24 拍板：档位入口单源=Segmented tab，列表筛选不再重复档维度）
    expect(listActiveActionItemFilterChipKeys(values)).toEqual([
      'ticketId',
      'productKeys',
      'statuses',
      'problemType',
      'journeyL1',
    ])
    expect(countActiveActionItemFilters(values)).toBe(5)
    expect(
      formatActionItemFilterChipLabel('productKeys', values, {
        productNameByKey: new Map([
          ['vpc', 'VPC'],
          ['eip', 'EIP'],
        ]),
      }),
    ).toBe('2 个')
    expect(formatActionItemFilterChipLabel('statuses', values)).toBe('待评估')
    expect(formatActionItemFilterChipLabel('ticketId', values)).toBe('T-001')
    expect(formatActionItemFilterChipLabel('problemType', values)).toBe('故障')
    expect(formatActionItemFilterChipLabel('journeyL1', values)).toBe('使用')
    expect(actionItemFiltersToListQuery(values)).toEqual({
      productKeys: 'vpc,eip',
      statuses: 'pending_evaluation',
      ticketId: 'T-001',
      problemType: '故障',
      journeyL1: '使用',
    })
  })
})

describe('buildActionItemProductFilterOptions', () => {
  it('keeps unique productKey values and prefers catalog names', () => {
    const options = buildActionItemProductFilterOptions(
      [
        { productKey: 'eip', productName: '弹性公网 IP' },
        { productKey: 'eip', productName: '弹性公网IP' },
        { productKey: 'custom_live', productName: '云直播' },
        { productKey: '', productName: '忽略空 key' },
      ],
      new Map([
        ['eip', '弹性公网IP'],
        ['vpc', '虚拟私有云'],
      ]),
    )
    expect(options).toHaveLength(3)
    expect(options.find((item) => item.value === 'eip')).toEqual({
      value: 'eip',
      label: '弹性公网IP',
    })
    expect(options.find((item) => item.value === 'custom_live')).toEqual({
      value: 'custom_live',
      label: '云直播',
    })
    expect(options.find((item) => item.value === 'vpc')).toEqual({
      value: 'vpc',
      label: '虚拟私有云',
    })
    const values = options.map((item) => item.value)
    expect(new Set(values).size).toBe(values.length)
  })

  it('excludes out-of-analysis-scope catalog products when catalog provided (11-24: 云主机/云硬盘等不该出现在复合搜索)', () => {
    // 分析范围口径 = enabled || analysisPostUseRating（与专题分析 analysisScope 同判据）
    /** @type {import('./productCatalogLoader.js').CatalogProduct[]} */
    const catalog = [
      { key: 'eip', name: '弹性公网IP', enabled: true, analysisPostUseRating: true, taxonomyKey: 'eip', specs: [] },
      { key: 'cvm', name: '云主机', enabled: false, analysisPostUseRating: false, taxonomyKey: 'cvm', specs: [] },
      { key: 'shared_bw', name: '共享带宽', enabled: false, analysisPostUseRating: true, taxonomyKey: 'shared_bw', specs: [] },
    ]
    const options = buildActionItemProductFilterOptions(
      [
        { productKey: 'eip', productName: '弹性公网IP' },
        { productKey: 'cvm', productName: '云主机' },
        { productKey: 'shared_bw', productName: '共享带宽' },
        { productKey: 'custom_legacy', productName: '库内历史遗留' },
      ],
      new Map(),
      catalog,
    )
    const values = options.map((item) => item.value)
    expect(values).toContain('eip')
    expect(values).toContain('shared_bw')
    expect(values).not.toContain('cvm')
    // 目录给出的范围外 key 一并排除（库内存量历史数据）
    expect(values).not.toContain('custom_legacy')
  })

  it('falls back to legacy behavior (no filtering) when catalog not provided', () => {
    const options = buildActionItemProductFilterOptions(
      [
        { productKey: 'elb', productName: '负载均衡' },
      ],
      new Map(),
    )
    expect(options.map((item) => item.value)).toEqual(['elb'])
  })
})

describe('actionItemFilterEditors', () => {
  it('validates and builds statuses draft（数据来源筛选项已删，11-24）', () => {
    expect(isActionItemFilterDraftValid('statuses', ['pending_evaluation'])).toBe(true)
    expect(isActionItemFilterDraftValid('statuses', [])).toBe(false)
    expect(
      buildActionItemFilterPatchFromDraft('statuses', [
        'pending_evaluation',
        'invalid_status',
        'in_progress',
      ]),
    ).toEqual({
      statuses: ['pending_evaluation', 'in_progress'],
    })
  })
})

describe('painPoint 全链（12-14 需求4：问题模糊筛选）', () => {
  /** @type {import('./actionItemFilterModel.js').ActionItemFilterValues} */
  const base = createEmptyActionItemFilters()

  it('editor kind 为 text、draft 读写与校验', () => {
    expect(getActionItemFilterEditorKind('painPoint')).toBe('text')
    const withPain = { ...base, painPoint: '带宽不足' }
    expect(readActionItemFilterDraftValue('painPoint', withPain)).toBe('带宽不足')
    expect(buildActionItemFilterPatchFromDraft('painPoint', '  带宽  ')).toEqual({
      painPoint: '带宽',
    })
    expect(isActionItemFilterDraftValid('painPoint', '带宽')).toBe(true)
    expect(isActionItemFilterDraftValid('painPoint', '   ')).toBe(false)
  })

  it('chip 激活、label、clear 与 listQuery 透传', () => {
    const values = { ...base, painPoint: '带宽不足' }
    expect(listActiveActionItemFilterChipKeys(values)).toEqual(['painPoint'])
    expect(countActiveActionItemFilters(values)).toBe(1)
    expect(formatActionItemFilterChipLabel('painPoint', values)).toBe('带宽不足')
    const cleared = clearActionItemFilterKey('painPoint', values)
    expect(cleared.painPoint).toBe('')
    expect(listActiveActionItemFilterChipKeys(cleared)).toEqual([])
    expect(actionItemFiltersToListQuery(values)).toEqual({
      painPoint: '带宽不足',
    })
    expect(actionItemFiltersToListQuery(base)).toEqual({})
  })
})

describe('impactedProductName 全链（12-15 需求6：影响产品筛选）', () => {
  /** @type {import('./actionItemFilterModel.js').ActionItemFilterValues} */
  const base = createEmptyActionItemFilters()

  it('editor kind 为 enum、draft 读写与校验', () => {
    expect(getActionItemFilterEditorKind('impactedProductName')).toBe('enum')
    const withImpacted = { ...base, impactedProductName: '弹性IP' }
    expect(readActionItemFilterDraftValue('impactedProductName', withImpacted)).toBe('弹性IP')
    expect(buildActionItemFilterPatchFromDraft('impactedProductName', '  弹性IP  ')).toEqual({
      impactedProductName: '弹性IP',
    })
    expect(isActionItemFilterDraftValid('impactedProductName', '弹性IP')).toBe(true)
    expect(isActionItemFilterDraftValid('impactedProductName', '')).toBe(false)
    expect(isActionItemFilterDraftValid('impactedProductName', null)).toBe(false)
  })

  it('chip 激活顺序（「关联」组）、label、clear 与 listQuery 透传', () => {
    const values = /** @type {import('./actionItemFilterModel.js').ActionItemFilterValues} */ ({
      ...base,
      ticketId: 'T-100',
      impactedProductName: '弹性IP',
      productKeys: ['vpc'],
      statuses: /** @type {import('./actionItemFilterModel.js').ActionItemStatus[]} */ (['in_progress']),
    })
    // 「影响产品」归「关联」组（与关联工单并列），chip 顺序 = ticketId → impactedProductName → productKeys → statuses
    expect(listActiveActionItemFilterChipKeys(values)).toEqual([
      'ticketId',
      'impactedProductName',
      'productKeys',
      'statuses',
    ])
    expect(countActiveActionItemFilters(values)).toBe(4)
    expect(formatActionItemFilterChipLabel('impactedProductName', values)).toBe('弹性IP')
    const cleared = clearActionItemFilterKey('impactedProductName', values)
    expect(cleared.impactedProductName).toBe('')
    expect(listActiveActionItemFilterChipKeys(cleared)).toEqual([
      'ticketId',
      'productKeys',
      'statuses',
    ])
    expect(actionItemFiltersToListQuery(values)).toEqual({
      ticketId: 'T-100',
      impactedProductName: '弹性IP',
      productKeys: 'vpc',
      statuses: 'in_progress',
    })
    expect(actionItemFiltersToListQuery(base)).toEqual({})
  })

  it('枚举选项来自 options.impactedProductOptions（范围实存口径）', async () => {
    const { listActionItemEnumOptionsForFilterKey } = await import('./actionItemFilterEditors.js')
    const options = {
      impactedProductOptions: [
        { label: '弹性IP', value: '弹性IP' },
        { label: '共享带宽', value: '共享带宽' },
      ],
    }
    expect(listActionItemEnumOptionsForFilterKey('impactedProductName', base, options)).toEqual([
      { label: '弹性IP', value: '弹性IP' },
      { label: '共享带宽', value: '共享带宽' },
    ])
    expect(listActionItemEnumOptionsForFilterKey('impactedProductName', base, {})).toEqual([])
  })
})
