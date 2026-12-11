import { useEffect, useMemo, useState } from 'react'
import { Select, Segmented, Space, Typography } from 'antd'
import { listProducts, filterProductsByCatalog } from '../../lib/productTaxonomy.js'
import { getEnabledProducts, isManagedCatalogLoaded } from '../../lib/productCatalogLoader.js'
import { filterFeedbacks } from '../../lib/productAnalytics.js'
import {
  buildJourneyStages,
  collectOverviewJourneyRecordsForMonths,
  filterRecordsByJourneySource,
  resolveJourneyComparisonWindow,
} from '../../lib/ticketStoryModel.js'
import TicketJourneyMap from './TicketJourneyMap.jsx'
import { hasWorkbenchAggregate, pickOverviewJourney } from '../../lib/workbenchStoredAggregates.js'

const SOURCE_OPTIONS = [
  { label: '全部反馈', value: 'all' },
  { label: '投诉', value: 'complaint' },
  { label: '咨询', value: 'consultation' },
]

/**
 * 综合概述总旅程图：产品与页面其他选择联动，来源仍在本图内切换，不写入快照。
 * 当前周期整段合计，对比上一整段周期。
 */
export default function OverviewJourneyMap({
  feedbacks = [],
  currentPeriod = null,
  product: productProp,
  onProductChange,
  workbench = null,
}) {
  const [productLocal, setProductLocal] = useState('')
  const controlled = onProductChange != null
  const product = controlled ? (productProp || '') : productLocal
  const setProduct = (value) => {
    const next = value || ''
    if (controlled) onProductChange(next)
    else setProductLocal(next)
  }
  /** @type {import('react').StateHook<'all' | 'complaint' | 'consultation'>} */
  const [sourceFilter, setSourceFilter] = useState('all')
  const comparison = useMemo(() => resolveJourneyComparisonWindow(currentPeriod), [currentPeriod])
  const currentRecords = useMemo(
    () => collectOverviewJourneyRecordsForMonths(feedbacks, comparison.currentMonths),
    [feedbacks, comparison.currentMonths],
  )
  const previousRecords = useMemo(
    () => collectOverviewJourneyRecordsForMonths(feedbacks, comparison.previousMonths),
    [feedbacks, comparison.previousMonths],
  )
  const enabledProducts = useMemo(() => getEnabledProducts(), [])
  const catalogReady = useMemo(() => isManagedCatalogLoaded(), [])
  // 2026-12-12 联动修正：产品下拉计数随「全部反馈/投诉/咨询」来源开关收窄——
  // 统计源与旅程图数据（buildJourneyStages 内 filterRecordsByJourneySource）同口径，
  // 避免切「投诉」后计数仍为投诉+咨询合计。口径先例：反馈库 quickScope 修复（同日）。
  const productCountRecords = useMemo(
    () => filterRecordsByJourneySource(currentRecords, sourceFilter),
    [currentRecords, sourceFilter],
  )
  const products = useMemo(
    () => catalogReady ? filterProductsByCatalog(enabledProducts, listProducts(productCountRecords)) : listProducts(productCountRecords),
    [productCountRecords, enabledProducts, catalogReady],
  )

  useEffect(() => {
    if (controlled) return
    if (product && !products.some((item) => item.name === product)) {
      setProductLocal('')
    }
  }, [controlled, product, products])

  const journeyModel = useMemo(() => {
    if (hasWorkbenchAggregate(workbench)) {
      const stored = pickOverviewJourney(workbench, sourceFilter, product)
      if (stored) return stored
    }
    const current = product ? filterFeedbacks(currentRecords, { product }) : currentRecords
    const previous = product ? filterFeedbacks(previousRecords, { product }) : previousRecords
    return buildJourneyStages({
      currentRecords: current,
      previousRecords: previous,
      hasPreviousPeriod: comparison.previousMonths.length > 0 && comparison.currentMonths.length > 0,
      selectedProduct: product,
      sourceFilter,
      useMonthlyAverage: comparison.useMonthlyAverage,
      currentMonthCount: comparison.currentMonths.length,
    })
  }, [workbench, currentRecords, previousRecords, comparison, product, sourceFilter])

  return (
    <div className="page-card"><div className="page-card-header"><span className="page-card-title">用户旅程</span><div>{
        <Typography.Text type="secondary" className="text-xs">
          投诉仅含客户体验类
          {comparison.previousMonths.length ? ` · 对比${comparison.previousLabel}` : ''}
        </Typography.Text>
      }</div></div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Space size={8} wrap>
          <Typography.Text strong>产品</Typography.Text>
          <Select
            showSearch
            allowClear
            optionFilterProp="label"
            className="min-w-[220px]"
            placeholder="选择一个产品"
            value={product || undefined}
            options={[
              ...products.map((item) => ({ value: item.name, label: `${item.name} (${item.count})` })),
              ...(product && !products.some((item) => item.name === product)
                ? [{ value: product, label: product }]
                : []),
            ]}
            onChange={(value) => setProduct(value || '')}
          />
          <Segmented
            size="small"
            value={sourceFilter}
            options={SOURCE_OPTIONS}
            onChange={(value) => setSourceFilter(value)}
          />
        </Space>
      </div>
      <TicketJourneyMap
        layout={journeyModel.layout}
        stages={journeyModel.stages}
        highlights={journeyModel.highlights}
        sourceFilter={sourceFilter}
        selectedProduct={product}
        previousPeriodLabel={comparison.previousLabel}
        currentPeriodLabel={comparison.currentLabel}
        products={products}
        onProductChange={setProduct}
      />
    </div>
  )
}
