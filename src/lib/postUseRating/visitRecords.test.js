import { describe, expect, it } from 'vitest'
import { filterCustomerVisitRecords, filterVisitsByMonths, indexVisitsById, resolveCustomerVisit } from './visitRecords.js'
import { POST_USE_RATING_CATALOG_SEED_PRODUCTS, scopePostUseRatingRecords } from '../productCatalog/postUseRatingProducts.js'

describe('customer visit library drill-down', () => {
  it('matches the dashboard period and product count before applying customer filters', () => {
    const visits = [
      { id: 'visit-eip-april', importMonth: '2026-04', productName: '弹性公网IP', customerName: '客户甲' },
      { id: 'visit-eip-june', importMonth: '2026-06', productName: '弹性公网IP', customerName: '客户乙' },
      { id: 'visit-ecs-june', importMonth: '2026-06', productName: '云主机', customerName: '客户丙' },
      { id: 'visit-eip-july', importMonth: '2026-07', productName: '弹性公网IP', customerName: '客户丁' },
    ]
    const inQuarter = filterVisitsByMonths(visits, ['2026-04', '2026-05', '2026-06'])
    expect(filterCustomerVisitRecords(inQuarter, { product: '弹性公网IP' }).map((row) => row.id))
      .toEqual(['visit-eip-april', 'visit-eip-june'])
    expect(filterCustomerVisitRecords(inQuarter, { product: '弹性公网IP', customerNames: ['乙'] }).map((row) => row.id))
      .toEqual(['visit-eip-june'])
  })

  it('matches the parent product when a visit stores a specification name', () => {
    const visits = [
      { id: 'visit-ssl', importMonth: '2026-06', productName: 'SSL VPN', customerName: '客户甲' },
      { id: 'visit-vpn', importMonth: '2026-06', productName: '融合VPN', customerName: '客户乙' },
    ]
    const catalog = POST_USE_RATING_CATALOG_SEED_PRODUCTS
    const dashboardCount = scopePostUseRatingRecords(visits, catalog)
      .filter((record) => record.productName === '融合VPN').length
    const libraryRows = filterCustomerVisitRecords(visits, { product: '融合VPN', catalog })
    expect(dashboardCount).toBe(2)
    expect(libraryRows.map((row) => row.id)).toEqual(['visit-ssl', 'visit-vpn'])
  })
})

describe('resolveCustomerVisit（2026-12-18 设计 D22：明细按 customerVisitId 取回访内容，保留旧快照回退）', () => {
  const visits = [
    { id: 'visit-1', productName: '弹性公网IP', internalEvaluationDetail: '按 id 取到的评估', feedbackSummary: '' },
    { id: 'visit-2', productName: '弹性公网IP', internalEvaluationDetail: '', feedbackSummary: '按 id 取到的摘要' },
  ]
  const visitById = indexVisitsById(visits)

  it('indexVisitsById 按 id 建索引；空 id 跳过，重复 id 保留首个', () => {
    expect(indexVisitsById(undefined).size).toBe(0)
    const index = indexVisitsById([{ id: 'a' }, { id: '' }, { id: ' ' }, null, { id: 'a', productName: '重复' }])
    expect([...index.keys()]).toEqual(['a'])
    expect(index.get('a').productName).toBeUndefined()
  })

  it('明细带 customerVisitId 且能找到回访记录 → 返回该回访记录', () => {
    expect(resolveCustomerVisit({ customerVisitId: 'visit-1' }, visitById)?.internalEvaluationDetail).toBe('按 id 取到的评估')
    expect(resolveCustomerVisit({ customerVisitId: 'visit-2' }, visitById)?.feedbackSummary).toBe('按 id 取到的摘要')
  })

  it('带 id 但找不到回访记录（已删除）→ 返回 null，不回退旧快照', () => {
    const record = { customerVisitId: 'visit-gone', customerVisit: { internalEvaluationDetail: '旧快照' } }
    expect(resolveCustomerVisit(record, visitById)).toBeNull()
    expect(resolveCustomerVisit({ customerVisitId: 'visit-1' }, undefined)).toBeNull()
  })

  it('明细没有 id、带旧 customerVisit 快照 → 照旧返回快照内容（存量显示不变）', () => {
    const legacy = { internalEvaluationDetail: '旧快照评估', remark: '旧备注' }
    expect(resolveCustomerVisit({ customerVisit: legacy }, visitById)).toBe(legacy)
  })

  it('既无 id 也无快照 → 返回 null', () => {
    expect(resolveCustomerVisit({}, visitById)).toBeNull()
    expect(resolveCustomerVisit({ customerVisitId: '  ' }, visitById)).toBeNull()
    expect(resolveCustomerVisit({ customerVisit: 'not-an-object' }, visitById)).toBeNull()
    expect(resolveCustomerVisit(null, visitById)).toBeNull()
  })
})
