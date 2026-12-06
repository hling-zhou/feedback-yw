import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Button, Select, Space, Tag, Typography, message } from 'antd'
import { useInsights } from '../../context/InsightsContext.jsx'
import { workbenchTicketRecords } from '../../snapshots/recordScope.js'
import { filterFeedbacks } from '../../lib/productAnalytics.js'
import { localDateToday } from '../../lib/dateTimeDisplay.js'
import { listProducts, filterProductsByCatalog } from '../../lib/productTaxonomy.js'
import { getEnabledProducts, isManagedCatalogLoaded } from '../../lib/productCatalogLoader.js'
import { filterRecordsByImportMonths, resolveTrendMonthWindow } from '../../lib/workbenchTrendWindow.js'
import { prepareOverviewConclusionsForDisplay } from '../../snapshots/rehydrateOverviewRecommendations.js'
import { OVERVIEW_RECOMMENDATIONS_EMPTY_NOTE } from '../../snapshots/rehydrateOverviewRecommendations.js'
import { buildTicketStoryModel } from '../../lib/ticketStoryModel.js'
import { applyTicketWorkbenchAggregate } from '../../lib/workbenchStoredAggregates.js'
import { createActionItem, listActionItems } from '../../lib/actionItemClient.js'
import { isCustomerExperienceComplaint } from '../../domain/complaintCause.js'
import TicketStoryView from './TicketStoryView.jsx'

function resolveDriversEmptyState({
  sourceLabel,
  conclusions,
  recommendationsPendingRefresh,
  product,
  allRecommendations,
  filteredRecommendations,
}) {
  if ((filteredRecommendations || []).length > 0) return null

  if (recommendationsPendingRefresh) {
    return {
      kind: 'pending_refresh',
      alertType: 'warning',
      title: '当前快照待刷新',
      description: '当前快照未包含可展示的 V2 痛点聚类结果，请先点击「生成 / 刷新洞察」后再查看。',
    }
  }

  if (conclusions?.insufficientData) {
    return {
      kind: 'insufficient_data',
      alertType: 'info',
      title: '当前范围样本不足',
      description:
        conclusions.dataCoverageNotes?.[0] ||
        `${sourceLabel}当前范围样本不足，暂不生成典型问题。`,
    }
  }

  if (product && (allRecommendations || []).length > 0) {
    return {
      kind: 'product_empty',
      alertType: 'info',
      title: '当前产品暂无结果',
      description: `已切换到「${product}」，但该产品在当前周期未形成正式痛点聚类或小样本参考项，可切回“全部产品”查看整体结果。`,
    }
  }

  if (conclusions?.dataCoverageNotes?.includes(OVERVIEW_RECOMMENDATIONS_EMPTY_NOTE)) {
    return {
      kind: 'no_top10',
      alertType: 'info',
      title: '本期未形成痛点聚类 Top 10',
      description: OVERVIEW_RECOMMENDATIONS_EMPTY_NOTE,
    }
  }

  return {
    kind: 'no_top10',
    alertType: 'info',
    title: '当前范围暂无可展示结果',
    description: '当前范围未形成可展示的正式痛点聚类或小样本参考项。',
  }
}

export default function TicketDashboardView({
  snapshot,
  sourceLabel,
  product: productProp,
  onProductChange,
  onOpenFeedback,
}) {
  const { feedbacks, currentPeriod, orderVolumes, wanTouTargets, adapter, productCatalogMeta } = useInsights()
  const [productLocal, setProductLocal] = useState(productProp || '')
  const [actions, setActions] = useState([])
  const [creatingInsightId, setCreatingInsightId] = useState('')
  const controlled = onProductChange != null
  const product = controlled ? productProp || '' : productLocal
  const sourceType = snapshot.dataSourceType
  const complaintOnlyCx = sourceType === 'complaint_ticket'
  const periodRecords = useMemo(() => {
    const rows = workbenchTicketRecords(feedbacks, currentPeriod, snapshot)
    return complaintOnlyCx ? rows.filter(isCustomerExperienceComplaint) : rows
  }, [feedbacks, currentPeriod, snapshot, complaintOnlyCx])
  // 目录竞态修复（11-27 万投比目标值不渲染根因）：enabledProducts/catalogReady 原为空依赖
  // useMemo——managed 目录异步加载晚于组件挂载时，产品名解析不出 catalog key →
  // 万投比 productKey=null → 目标值/达标判断全空且永不重算。目录状态(productCatalogMeta)
  // 纳入依赖：加载完成触发 model/聚合重算。
  const enabledProducts = useMemo(() => getEnabledProducts(), [productCatalogMeta])
  const catalogReady = useMemo(() => isManagedCatalogLoaded(), [productCatalogMeta])
  const products = useMemo(
    () => catalogReady ? filterProductsByCatalog(enabledProducts, listProducts(periodRecords)) : listProducts(periodRecords),
    [periodRecords, enabledProducts, catalogReady],
  )
  const sourceAllRecords = useMemo(() => {
    const rows = feedbacks.filter((record) => (record.dataSourceType || 'complaint_ticket') === sourceType)
    return complaintOnlyCx ? rows.filter(isCustomerExperienceComplaint) : rows
  }, [feedbacks, sourceType, complaintOnlyCx])
  const trendWindow = useMemo(() => resolveTrendMonthWindow(currentPeriod), [currentPeriod])
  const records = useMemo(() => filterFeedbacks(periodRecords, { product: product || undefined }), [periodRecords, product])
  const trendRecords = useMemo(() => filterFeedbacks(filterRecordsByImportMonths(sourceAllRecords, trendWindow.months), { product: product || undefined }), [sourceAllRecords, trendWindow.months, product])
  const comparisonRecords = useMemo(() => filterFeedbacks(sourceAllRecords, { product: product || undefined }), [sourceAllRecords, product])

  useEffect(() => {
    if (!adapter) return
    let cancelled = false
    listActionItems({ linkedDataSources: sourceType, limit: 500 })
      .then((result) => { if (!cancelled) setActions(result.items || []) })
      .catch(() => { if (!cancelled) setActions([]) })
    return () => { cancelled = true }
  }, [adapter, sourceType])

  useEffect(() => {
    // 受控时产品属于工作台三页共用，本页选项里没有也不清掉，避免串页把选择抹掉。
    if (controlled) return
    if (product && !products.some((item) => item.name === product)) {
      setProductLocal('')
    }
  }, [product, products, controlled])

  const setProduct = useCallback((value) => {
    if (controlled) onProductChange?.(value || '')
    else setProductLocal(value || '')
  }, [controlled, onProductChange])

  const { conclusions, recommendationsPendingRefresh } = useMemo(
    () => prepareOverviewConclusionsForDisplay(snapshot?.aggregates?.planningConclusions),
    [snapshot?.aggregates?.planningConclusions],
  )
  const allRecommendations = conclusions?.recommendations || []
  const periodRecordIds = useMemo(() => new Set(periodRecords.map((record) => record.id)), [periodRecords])
  const sourceRecommendations = useMemo(() => {
    if (!complaintOnlyCx) return allRecommendations
    return allRecommendations.filter((item) => {
      const evidenceIds = item.evidenceRecordIds || []
      return evidenceIds.some((id) => periodRecordIds.has(id))
    })
  }, [allRecommendations, complaintOnlyCx, periodRecordIds])
  const recommendations = useMemo(
    () => sourceRecommendations.filter((item) => !product || item.scope?.product === product),
    [sourceRecommendations, product],
  )
  const driversEmptyState = useMemo(
    () =>
      resolveDriversEmptyState({
        sourceLabel,
        conclusions,
        recommendationsPendingRefresh,
        product,
        allRecommendations: sourceRecommendations,
        filteredRecommendations: recommendations,
      }),
    [
      sourceLabel,
      conclusions,
      recommendationsPendingRefresh,
      product,
      sourceRecommendations,
      recommendations,
    ],
  )
  const model = useMemo(() => buildTicketStoryModel({
    sourceType,
    sourceLabel,
    periodLabel: currentPeriod?.label || '当前范围',
    period: currentPeriod,
    records,
    trendRecords,
    comparisonRecords,
    trendMonths: trendWindow.months,
    snapshot,
    recommendations,
    actions,
    orderVolumes,
    wanTouTargets,
    baselineYear: trendWindow.baselineYear,
    selectedProduct: product,
    periodEndMonth: String(currentPeriod?.endDate || '').slice(0, 7),
    driversEmptyState,
  }), [sourceType, sourceLabel, currentPeriod, records, trendRecords, comparisonRecords, trendWindow.months, trendWindow.baselineYear, snapshot, recommendations, actions, orderVolumes, wanTouTargets, product, driversEmptyState, productCatalogMeta])
  const storedModel = useMemo(
    () => applyTicketWorkbenchAggregate(model, snapshot?.aggregates?.workbench, product, orderVolumes, wanTouTargets, trendWindow.baselineYear),
    [model, snapshot?.aggregates?.workbench, product, orderVolumes, wanTouTargets, trendWindow.baselineYear, productCatalogMeta],
  )

  const createAction = async (row) => {
    setCreatingInsightId(row.insightId)
    try {
      const created = await createActionItem({
        content: `改善「${row.pain}」相关问题`,
        detail: `${row.ticketCount} 条工单证据；${row.basis}`,
        productName: row.product,
        status: 'pending_evaluation',
        painPointSnapshot: row.pain,
        problemTypeSnapshot: row.evidence[0]?.problemType || '',
        journeyL1Snapshot: row.evidence[0]?.journeyL1 || '',
        journeyL2Snapshot: row.evidence[0]?.journeyL2 || '',
        linkedTicketIds: row.evidence.map((record) => record.ticketId).filter(Boolean),
        linkedDataSources: [sourceType],
        linkedInsightIds: row.insightIds?.length ? row.insightIds : [row.insightId],
        evidenceRecordIds: row.evidenceIds,
        insightTheme: row.pain,
        firstProposedAt: localDateToday(),
      })
      setActions((items) => [created, ...items])
      message.success('已创建举措并关联问题证据')
    } catch (error) {
      message.error(error?.message || '创建举措失败')
    } finally {
      setCreatingInsightId('')
    }
  }

  if (!periodRecords.length) {
    return (
      <div className="page-card">
        <Typography.Text type="secondary">
          {complaintOnlyCx
            ? `当前周期内暂无「客户体验类」${sourceLabel}数据，请先导入或调整周期。`
            : `当前周期内暂无「${sourceLabel}」数据，请先导入。`}
        </Typography.Text>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="page-card-sm"><div className="page-card-header"><span className="page-card-title">{`${sourceLabel}综合分析`}</span></div>
        <Space size={[8, 8]} wrap>
          <Typography.Text strong>产品</Typography.Text>
          <Select showSearch optionFilterProp="label" className="min-w-[220px]" value={product} options={[{ value: '', label: `全部产品 (${periodRecords.length})` }, ...products.map((item) => ({ value: item.name, label: `${item.name} (${item.count})` })), ...(product && !products.some((item) => item.name === product) ? [{ value: product, label: product }] : [])]} onChange={setProduct} />
          <Tag color="blue">当前范围：{storedModel.scope.periodLabel}</Tag>
          {complaintOnlyCx ? <Tag color="purple">仅客户体验类投诉</Tag> : null}
          <Tag>产品 {storedModel.scope.productCount}</Tag>
          <Tag>有效工单 {storedModel.scope.total}</Tag>
          <Tag color={storedModel.scope.qualityWarningCount ? 'gold' : 'green'}>{storedModel.scope.qualityStatus}</Tag>
          <Tag>聚类 {storedModel.scope.clusteringVersion}</Tag>
        </Space>
      </div>
      {storedModel.scope.qualityWarningCount ? <Alert type="warning" showIcon title={`当前范围有 ${storedModel.scope.qualityWarningCount} 项数据质量或快照问题`} action={<Button type="link" href="#ticket-appendix">查看附录</Button>} /> : null}
      <TicketStoryView
        model={storedModel}
        snapshot={snapshot}
        creatingInsightId={creatingInsightId}
        onCreateAction={(row) => void createAction(row)}
        onOpenFeedback={onOpenFeedback}
        products={products}
        onProductChange={setProduct}
      />
    </div>
  )
}
