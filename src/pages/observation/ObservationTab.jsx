import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Button,
  DatePicker,
  Drawer as AntDrawer,
  Dropdown,
  Modal,
  Tooltip,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd'
import { DownloadOutlined, ReloadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useNavigate } from 'react-router-dom'
import {
  listObservationIssues,
  promoteObservationIssue,
  revertObservationPromotion,
  getObservationIssue,
  getObservationIssueStats,
  updateObservationIssue,
  deleteObservationIssue,
  detachObservationLink,
  reviewObservationMatch,
} from '../../lib/observationClient.js'
import {
  OBSERVATION_ISSUE_CHART_COLORS,
  OBSERVATION_ISSUE_STATUSES,
  OBSERVATION_ISSUE_STATUS_LABELS,
  OBSERVATION_LINK_STATUS_LABELS,
  OBSERVATION_LINK_SOURCE_LABELS,
  OBSERVATION_SUMMARY_MAX_LENGTH,
  validateObservationKeywords,
  formatObservationLastSeen,
} from '../../domain/observationIssue.js'
import {
  ACTION_ITEM_CONTENT_MAX_LENGTH,
  ACTION_ITEM_DETAIL_MAX_LENGTH,
  getActionItemStatusSelectOptions,
} from '../../domain/actionItem.js'
import {
  actionItemStatusRequiresEmptySchedule,
  actionItemStatusRequiresSchedule,
} from '../../domain/actionItemStatusRules.js'
import ActionItemRequirementLinkFields, {
  normalizeRequirementTicketIdsFromForm,
} from '../../components/actions/ActionItemRequirementLinkFields.jsx'
import { buildNewActionProductOptions } from '../../components/actions/EstablishedActionFields.jsx'
import {
  ACTION_FORM_MODAL_CLASS_NAMES,
  ACTION_FORM_MODAL_STYLES,
} from '../../components/actions/actionFormModalStyles.js'
import { DEFAULT_OBSERVATION_PROMOTION_THRESHOLD } from '../../lib/storage.js'
import { listProducts } from '../../lib/productTaxonomy.js'
import { suggestObservationKeywords } from '../../lib/observation/keywordSuggest.js'
import ActionItemProductStatusChart from '../../components/charts/ActionItemProductStatusChart.jsx'
import { formatSharePercent } from '../../domain/ticketTodo.js'
import {
  buildObservationIssuesCsv,
  downloadObservationCsv,
} from '../../lib/observation/observationExportCsv.js'
import { useAuth } from '../../context/AuthContext.jsx'
import { useFeedbacks } from '../../context/FeedbackContext.jsx'
import { paginationShowTotal } from '../../lib/paginationTotal.js'

/** @typedef {import('../../domain/observationIssue.js').ObservationIssue} ObservationIssue */
/** @typedef {import('../../domain/observationIssue.js').ObservationIssueLink} ObservationIssueLink */

const STATUS_TAG_COLOR = {
  watching: 'processing',
  promoted: 'purple',
  archived: 'default',
}

const CONFIDENCE_TAG_COLOR = {
  high: 'gold',
  medium: 'blue',
  low: 'default',
}

const DATA_SOURCE_LABELS = {
  complaint_ticket: '投诉工单',
  consultation_ticket: '咨询工单',
  post_use_rating: '用后即评',
}

const SOURCE_MIX_LABELS = {
  all: '全部',
  has_ticket: '含工单证据',
  rating_only: '仅评价证据',
}

/**
 * 留观问题 Tab（/actions?tab=observation）：上段清单 + 下段待复核队列。
 * 展开行 = 快速读证据；详情侧滑 = 维护问题本体（两入口设计）。
 *
 * @param {Object} props
 * @param {(link: { recordId?: string, recordDataSource?: string, ticketId?: string }) => void | Promise<void>} [props.onOpenRecord] - 跳转记录 drawer（由 Tab 宿主注入，反馈库联动）
 */
export default function ObservationTab({ onOpenRecord }) {
  const { can } = useAuth()
  const canEdit = can('editRecord')
  const navigate = useNavigate()
  const { settings, feedbacks } = useFeedbacks()
  const [exporting, setExporting] = useState(false)

  // 产品筛选下拉 options（仓库惯例：FeedbackContext + listProducts，与 Actions 同源同构）
  const productOptions = useMemo(
    () => listProducts(feedbacks).map((p) => ({ value: p.key, label: p.name })),
    [feedbacks],
  )

  // 升级为举措 Modal（2026-12-10 改版：表单填写举措内容，对齐「新建举措」）
  const [promoteOpen, setPromoteOpen] = useState(false)
  const [promoteIssue, setPromoteIssue] = useState(/** @type {ObservationIssue | null} */ (null))
  const [promoteSaving, setPromoteSaving] = useState(false)
  const [revertingId, setRevertingId] = useState(null)
  const [promoteForm] = Form.useForm()
  const promoteRequirementLinkEnabled = Form.useWatch('requirementLinkEnabled', promoteForm)
  const promoteStatusValue = Form.useWatch('status', promoteForm)
  const promoteScheduleRequired = promoteStatusValue === 'in_progress'
  const promoteScheduleDisabled = Boolean(
    promoteStatusValue && actionItemStatusRequiresEmptySchedule(promoteStatusValue),
  )

  const handleExport = async (scope) => {
    setExporting(true)
    try {
      const result = await listObservationIssues({
        ...(scope === 'filtered'
          ? {
              keyword: filters.keyword || undefined,
              status: filters.status || undefined,
              productKey: filters.productKey || undefined,
              sourceMix: filters.sourceMix,
            }
          : {}),
        page: 1,
        pageSize: 100,
      })
      // 分页取全（pageSize 上限 100）：循环取完
      /** @type {typeof result.issues} */
      let allIssues = result.issues
      const totalPages = Math.ceil(result.total / result.pageSize)
      for (let p = 2; p <= totalPages; p += 1) {
        const next = await listObservationIssues({
          ...(scope === 'filtered'
            ? {
                keyword: filters.keyword || undefined,
                status: filters.status || undefined,
                productKey: filters.productKey || undefined,
                sourceMix: filters.sourceMix,
              }
            : {}),
          page: p,
          pageSize: 100,
        })
        allIssues = allIssues.concat(next.issues)
      }
      // 证据明细：逐 issue 拉 links（cap 内）
      const capped = allIssues.slice(0, 5000)
      const linksByIssue = []
      for (const issue of capped) {
        const detail = await getObservationIssue(issue.id)
        linksByIssue.push({ issueId: issue.id, links: detail.links })
      }
      const { csv, rowCount, truncated } = buildObservationIssuesCsv({
        issues: capped,
        linksByIssue,
      })
      const datePart = new Date().toISOString().slice(0, 10)
      const scopePart = scope === 'filtered' ? '当前筛选' : '全部'
      downloadObservationCsv(csv, `留观问题-${scopePart}-${datePart}.csv`)
      messageApi.success(`已导出 ${rowCount} 条留观问题${truncated ? '（超出上限已截断）' : ''}`)
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const openPromoteModal = (issue) => {
    setPromoteIssue(issue)
    promoteForm.resetFields()
    promoteForm.setFieldsValue({
      // 12-15 D1：升级选产品（需求3）——默认当前问题归属产品，可改选并集内其他产品
      productKey: issue?.productKey || undefined,
      content: '',
      detail: '',
      status: 'pending_evaluation',
      requirementLinkEnabled: false,
      requirementTicketIds: [''],
    })
    setPromoteOpen(true)
  }

  const handlePromoteSave = async () => {
    if (!promoteIssue) return
    const values = await promoteForm.validateFields()
    const requirementLinkEnabled = Boolean(values.requirementLinkEnabled)
    const linkedRequirementTicketIds = requirementLinkEnabled
      ? normalizeRequirementTicketIdsFromForm(values.requirementTicketIds)
      : []
    if (requirementLinkEnabled && !linkedRequirementTicketIds.length) {
      messageApi.warning('关联需求工单时请填写至少一个工单号')
      return
    }
    setPromoteSaving(true)
    try {
      const res = await promoteObservationIssue(promoteIssue.id, {
        // 12-15 D1：改选产品时显式传 key（服务端 productKey 优先，缺省回退 issue.productKey）
        productKey: values.productKey?.trim() || undefined,
        content: values.content.trim(),
        detail: values.detail?.trim() || '',
        status: requirementLinkEnabled ? 'pending_evaluation' : values.status ?? 'pending_evaluation',
        scheduleAt:
          requirementLinkEnabled || !values.scheduleAt
            ? ''
            : dayjs(values.scheduleAt).format('YYYY-MM-DD'),
        linkedRequirementTicketIds,
      })
      messageApi.success('已升级为举措，可前往「问题与举措 · 产品举措与进展」跟进')
      void res.actionItemId
      setPromoteOpen(false)
      setPromoteIssue(null)
      await Promise.all([reload(), loadStats()])
    } catch (err) {
      const text = err instanceof Error ? err.message : '升级失败'
      if (text.includes('不能重复升级')) messageApi.warning(text)
      else messageApi.error(text)
    } finally {
      setPromoteSaving(false)
    }
  }

  // 回退升级（2026-12-10 需求，临时功能）：删除升级产生的整条举措，问题恢复「观察中」
  const handleRevertPromotion = async (issue) => {
    setRevertingId(issue.id)
    try {
      await revertObservationPromotion(issue.id)
      messageApi.success('已回退：举措已删除，留观问题恢复「观察中」')
      await Promise.all([reload(), loadStats()])
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : '回退失败')
    } finally {
      setRevertingId(null)
    }
  }
  const promotionThreshold =
    typeof settings?.observationPromotionThreshold === 'number'
      ? settings.observationPromotionThreshold
      : DEFAULT_OBSERVATION_PROMOTION_THRESHOLD
  const [messageApi, contextHolder] = message.useMessage()

  // 12-15 D1：升级 Modal 产品下拉（并集口径单源复用 buildNewActionProductOptions——
  // 当前问题 productKey 归一补项，未入目录的自定义产品也能显示）
  const promoteProductOptions = useMemo(
    () => buildNewActionProductOptions(promoteIssue?.productKey),
    [promoteIssue?.productKey],
  )

  const [issues, setIssues] = useState(/** @type {(ObservationIssue & { ticketCount: number, ratingCount: number })[]} */ ([]))
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [loading, setLoading] = useState(false)
  const [filters, setFilters] = useState({ keyword: '', status: '', productKey: '', sourceMix: 'all' })
  const [stats, setStats] = useState({
    counts: /** @type {Record<string, number>} */ ({ watching: 0, promoted: 0, archived: 0 }),
    total: 0,
    promotionRate: 0,
    byProduct: /** @type {Array<{ productKey: string, productName: string, counts: Record<string, number>, total: number, rate: number }>} */ ([]),
    pendingTotal: 0,
  })

  // 展开行状态（快速读证据）
  const [expandedIssueId, setExpandedIssueId] = useState(null)
  const [issueLinks, setIssueLinks] = useState(/** @type {ObservationIssueLink[]} */ ([]))
  const [linksLoading, setLinksLoading] = useState(false)

  // 详情侧滑状态（维护本体）
  const [detailOpen, setDetailOpen] = useState(false)
  const [detailIssue, setDetailIssue] = useState(/** @type {ObservationIssue | null} */ (null))
  const [detailLinks, setDetailLinks] = useState(/** @type {ObservationIssueLink[]} */ ([]))
  const [detailForm] = Form.useForm()
  const [savingDetail, setSavingDetail] = useState(false)

  const loadStats = useCallback(async () => {
    try {
      const data = await getObservationIssueStats()
      setStats({
        counts: { watching: 0, promoted: 0, archived: 0, ...(data.counts || {}) },
        total: Number(data.total) || 0,
        promotionRate: Number(data.promotionRate) || 0,
        byProduct: Array.isArray(data.byProduct) ? data.byProduct : [],
        pendingTotal: Number(data.pendingTotal) || 0,
      })
    } catch {
      // 统计失败不阻断列表；下次写操作/刷新自然重试
    }
  }, [])

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const result = await listObservationIssues({
        page,
        pageSize,
        keyword: filters.keyword || undefined,
        status: filters.status || undefined,
        productKey: filters.productKey || undefined,
        sourceMix: filters.sourceMix,
      })
      setIssues(result.issues)
      setTotal(result.total)
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : '加载留观问题失败')
    } finally {
      setLoading(false)
    }
  }, [page, pageSize, filters, messageApi])

  useEffect(() => {
    void reload()
    void loadStats()
  }, [reload, loadStats])

  const loadLinksFor = useCallback(async (issueId) => {
    setLinksLoading(true)
    try {
      const { links } = await getObservationIssue(issueId)
      setIssueLinks(links)
    } catch {
      setIssueLinks([])
    } finally {
      setLinksLoading(false)
    }
  }, [])

  useEffect(() => {
    if (expandedIssueId) void loadLinksFor(expandedIssueId)
  }, [expandedIssueId, loadLinksFor])

  const handleReviewPending = async (link, action) => {
    try {
      await reviewObservationMatch(link.id, action)
      messageApi.success(action === 'confirm' ? '已确认关联' : '已否决建议')
      if (expandedIssueId) await loadLinksFor(expandedIssueId)
      await Promise.all([reload(), loadStats()])
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : '操作失败')
    }
  }

  const handleDetachFromExpanded = async (link) => {
    try {
      await detachObservationLink(link.issueId, link.id)
      messageApi.success('已解除关联')
      if (expandedIssueId) await loadLinksFor(expandedIssueId)
      await Promise.all([reload(), loadStats()])
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : '解除失败')
    }
  }

  const keywordSuggestions = useMemo(() => {
    if (!detailIssue) return []
    return suggestObservationKeywords({
      summary: detailIssue.summary || detailIssue.title,
      existingKeywords: detailIssue.payload?.keywords || [],
      limit: 4,
    })
  }, [detailIssue])

  const adoptKeyword = (kw) => {
    // 关键词表单已改 Select mode="tag"（2026-12-17）：表单值即 string[]，直接 push
    const cur = detailForm.getFieldValue('keywords')
    const parts = Array.isArray(cur) ? cur.map((k) => String(k).trim()).filter(Boolean) : []
    if (parts.includes(kw)) return
    detailForm.setFieldsValue({ keywords: [...parts, kw] })
  }

  const openDetail = async (issue) => {
    setDetailIssue(issue)
    setDetailOpen(true)
    detailForm.setFieldsValue({
      title: issue.title,
      summary: issue.summary,
      // Select mode="tag" 的 value 是 string[]，直接回传已存关键词数组
      keywords: [...(issue.payload?.keywords || [])],
      notes: issue.payload?.notes || '',
      status: issue.status,
    })
    try {
      const { links } = await getObservationIssue(issue.id)
      setDetailLinks(links)
    } catch {
      setDetailLinks([])
    }
  }

  const handleSaveDetail = async () => {
    if (!detailIssue) return
    const values = await detailForm.validateFields()
    setSavingDetail(true)
    try {
      const { issue } = await updateObservationIssue(detailIssue.id, {
        title: values.title,
        summary: values.summary,
        // 表单值已是 string[]（Select mode="tag"），不再做分隔符拆分
        keywords: Array.isArray(values.keywords)
          ? values.keywords.map((k) => String(k || '').trim()).filter(Boolean)
          : [],
        notes: values.notes || '',
        status: values.status,
      })
      messageApi.success('已保存')
      setDetailIssue(issue)
      setDetailOpen(false)
      await Promise.all([reload(), loadStats()])
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSavingDetail(false)
    }
  }

  const handleDeleteIssue = async (issue) => {
    try {
      await deleteObservationIssue(issue.id)
      messageApi.success('已删除')
      await Promise.all([reload(), loadStats()])
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : '删除失败')
    }
  }

  const confirmedLinks = useMemo(
    () => issueLinks.filter((l) => l.linkStatus === 'confirmed'),
    [issueLinks],
  )
  const ticketLinks = confirmedLinks.filter((l) => l.recordDataSource !== 'post_use_rating')
  const ratingLinks = confirmedLinks.filter((l) => l.recordDataSource === 'post_use_rating')
  const pendingLinks = issueLinks.filter((l) => l.linkStatus === 'pending_suggest')

  const columns = [
    { title: '产品', dataIndex: 'productName', width: 140, ellipsis: true },
    { title: '问题标题', dataIndex: 'title', ellipsis: true,
      render: (v, record) => (
        <span className="inline-flex items-center gap-1.5">
          <Button type="link" size="small" className="!px-0" onClick={() => void openDetail(record)}>
            {v}
          </Button>
          {record.status === 'watching' && record.occurrenceCount >= promotionThreshold ? (
            <Tooltip title={`出现次数已达 ${record.occurrenceCount} 次（阈值 ${promotionThreshold}），建议升级为正式举措`}>
              <Tag color="orange" className="!m-0">建议升级</Tag>
            </Tooltip>
          ) : null}
        </span>
      ) },
    { title: '关键词', key: 'keywords', width: 180,
      // 超出省略 + 悬停气泡：复用全仓 Typography.Text ellipsis 先例
      // （ActionItemDrawer:669 / ApiPatrolFailuresContent:772），不手写 truncate
      render: (_, record) => {
        const kws = record.payload?.keywords || []
        if (!kws.length) return <span className="text-ink-400">—</span>
        const text = kws.join('、')
        return (
          <Typography.Text className="block min-w-0 text-xs" ellipsis={{ tooltip: text }}>
            {text}
          </Typography.Text>
        )
      } },
    { title: '出现', dataIndex: 'occurrenceCount', width: 70, align: 'center' },
    { title: '工单', dataIndex: 'ticketCount', width: 60, align: 'center' },
    { title: '评价', dataIndex: 'ratingCount', width: 60, align: 'center' },
    { title: '最近出现', dataIndex: 'lastSeenAt', width: 100,
      render: (v) => formatObservationLastSeen(v) || '—' },
    { title: '状态', dataIndex: 'status', width: 90,
      render: (v) => <Tag color={STATUS_TAG_COLOR[v]}>{OBSERVATION_ISSUE_STATUS_LABELS[v] || v}</Tag> },
    { title: '操作', key: 'actions', width: 230, fixed: 'right',
      render: (_, record) => (
        <Space size={0} onClick={(e) => e.stopPropagation()}>
          <Button size="small" type="link" onClick={() => void openDetail(record)}>
            详情
          </Button>
          {canEdit && record.status === 'watching' ? (
            <Button
              size="small"
              type="link"
              onClick={() => openPromoteModal(record)}
              className={record.occurrenceCount >= promotionThreshold ? 'font-medium' : undefined}
            >
              升级
            </Button>
          ) : null}
          {record.status === 'promoted' ? (
            <Tooltip title="已升级为举措，点击前往查看">
              <Button
                size="small"
                type="link"
                onClick={() => navigate('/actions?tab=product')}
              >
                已升级
              </Button>
            </Tooltip>
          ) : null}
          {/* 回退升级（2026-12-10 需求，临时功能）：删除升级产生的举措，问题恢复「观察中」 */}
          {canEdit && record.status === 'promoted' ? (
            <Popconfirm
              title="回退将删除升级产生的举措（含其排期），本留观问题恢复「观察中」，问题标题与关联证据保留。确定回退？"
              okText="回退"
              okButtonProps={{ danger: true }}
              onConfirm={() => void handleRevertPromotion(record)}
            >
              <Button size="small" type="link" danger loading={revertingId === record.id}>
                回退
              </Button>
            </Popconfirm>
          ) : null}
          {/* 已升级的留观问题不支持删除（2026-12-10 需求）：防 promotedFromObservation 悬挂死链 */}
          {canEdit && record.status !== 'promoted' ? (
            <Popconfirm
              title="删除该留观问题及其全部关联证据？"
              okText="删除"
              okButtonProps={{ danger: true }}
              onConfirm={() => void handleDeleteIssue(record)}
            >
              <Button size="small" type="link" danger>
                删除
              </Button>
            </Popconfirm>
          ) : null}
        </Space>
      ) },
  ]

  return (
    <div className="space-y-4">
      {contextHolder}
      <div className="page-card-sm overflow-visible">
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {OBSERVATION_ISSUE_STATUSES.map((status) => (
              <div
                key={status}
                className="inline-flex min-w-[5.5rem] items-baseline gap-1.5 rounded-md border border-ink-100 bg-ink-50/60 px-2.5 py-1"
              >
                <span className="text-xs text-ink-500">{OBSERVATION_ISSUE_STATUS_LABELS[status]}</span>
                <span className="text-base font-semibold tabular-nums text-ink-900">
                  {stats.counts[status] ?? 0}
                </span>
              </div>
            ))}
            <div className="inline-flex min-w-[5.5rem] items-baseline gap-1.5 rounded-md border border-ink-100 bg-ink-50/60 px-2.5 py-1">
              <span className="text-xs text-ink-500">待复核建议</span>
              <span className="text-base font-semibold tabular-nums text-ink-900">
                {stats.pendingTotal}
              </span>
            </div>
            <div className="inline-flex min-w-[5.5rem] items-baseline gap-1.5 rounded-md border border-ink-100 bg-ink-50/60 px-2.5 py-1">
              <span className="text-xs text-ink-500">升级率</span>
              <span className="text-base font-semibold tabular-nums text-ink-900">
                {formatSharePercent(stats.promotionRate)}
              </span>
            </div>
          </div>
          <div>
            <Typography.Text type="secondary" className="mb-2 block text-xs">
              分产品 · 分状态 · 升级率
            </Typography.Text>
            <ActionItemProductStatusChart
              data={stats.byProduct}
              statuses={OBSERVATION_ISSUE_STATUSES}
              statusLabels={OBSERVATION_ISSUE_STATUS_LABELS}
              statusColors={OBSERVATION_ISSUE_CHART_COLORS}
              rateLabel="升级率"
              countNoun="个留观问题"
              showLinkedFeedback={false}
            />
          </div>
        </div>
      </div>

      <div className="page-card-sm page-section-sm space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input.Search
          allowClear
          placeholder="搜索问题标题、描述或关键词"
          className="!w-[400px]"
          defaultValue=""
          onSearch={(v) => { setPage(1); setFilters((f) => ({ ...f, keyword: v })) }}
        />
        <Select
          className="!w-36"
          value={filters.status || undefined}
          allowClear
          placeholder="状态"
          options={Object.entries(OBSERVATION_ISSUE_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
          onChange={(v) => { setPage(1); setFilters((f) => ({ ...f, status: v || '' })) }}
        />
        <Select
          className="!w-40"
          value={filters.productKey || undefined}
          allowClear
          placeholder="产品"
          showSearch
          optionFilterProp="label"
          options={productOptions}
          onChange={(v) => { setPage(1); setFilters((f) => ({ ...f, productKey: v || '' })) }}
        />
        <Select
          className="!w-36"
          value={filters.sourceMix}
          options={Object.entries(SOURCE_MIX_LABELS).map(([value, label]) => ({ value, label }))}
          onChange={(v) => { setPage(1); setFilters((f) => ({ ...f, sourceMix: v || 'all' })) }}
        />
        <Button icon={<ReloadOutlined />} onClick={() => { void reload(); void loadStats() }}>
          刷新
        </Button>
        <Dropdown
          menu={{
            items: [
              { key: 'filtered', label: '导出当前筛选' },
              { key: 'all', label: '导出全部' },
            ],
            onClick: ({ key }) => void handleExport(key),
          }}
        >
          <Button icon={<DownloadOutlined />} loading={exporting}>
            导出
          </Button>
        </Dropdown>
        <Typography.Text type="secondary" className="text-xs">
          共 {total} 个留观问题
        </Typography.Text>
      </div>

      <Table
        rowKey="id"
        size="small"
        loading={loading}
        columns={columns}
        dataSource={issues}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: false,
          onChange: (p) => setPage(p),
          showTotal: paginationShowTotal,
        }}
        locale={{
          emptyText:
            total === 0 && !loading
              ? '暂无留观问题。在工单/评价详情的「留观问题」卡片点「纳入观察」，或在处理待办时选「转留观」即可创建。'
              : '没有匹配的留观问题，试试调整筛选条件。',
        }}
        expandable={{
          expandedRowKeys: expandedIssueId ? [expandedIssueId] : [],
          onExpand: (expanded, record) => setExpandedIssueId(expanded ? record.id : null),
          expandedRowRender: () => (
            <div className="space-y-2 py-1">
              {detailOfExpanded(linksLoading, issueLinks, {
                ticketLinks,
                ratingLinks,
                pendingLinks,
                canEdit,
                onReview: handleReviewPending,
                onDetach: handleDetachFromExpanded,
                onOpenRecord,
              })}
            </div>
          ),
        }}
      />
      </div>

      <AntDrawer
        open={detailOpen}
        width={720}
        title={
          detailIssue ? (
            <div className="flex w-full min-w-0 flex-col gap-1 pr-6">
              <span className="text-base font-semibold leading-none">留观问题</span>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Typography.Text className="min-w-0 truncate text-xs" ellipsis={{ tooltip: detailIssue.title }}>
                  {detailIssue.title}
                </Typography.Text>
                <Tag color={STATUS_TAG_COLOR[detailIssue.status]}>
                  {OBSERVATION_ISSUE_STATUS_LABELS[detailIssue.status] || detailIssue.status}
                </Tag>
                <Typography.Text type="secondary" className="text-xs">
                  出现 {detailIssue.occurrenceCount ?? '—'} 次
                </Typography.Text>
              </div>
            </div>
          ) : (
            <span>留观问题</span>
          )
        }
        onClose={() => setDetailOpen(false)}
        styles={{
          section: { overflow: 'hidden' },
          body: { overflowX: 'hidden', overflowY: 'auto' },
        }}
        footer={
          canEdit ? (
            <Space className="w-full justify-end">
              <Button onClick={() => setDetailOpen(false)}>取消</Button>
              <Button type="primary" loading={savingDetail} onClick={() => void handleSaveDetail()}>
                保存
              </Button>
            </Space>
          ) : null
        }
      >
        {detailIssue ? (
          <div className="min-w-0 max-w-full drawer-space-y overflow-x-hidden">
            <div className="drawer-section-gap">
              <div className="section-title">问题本体</div>
              <div className="page-card-sm">
                {canEdit ? (
                <Form form={detailForm} layout="vertical">
                  <Form.Item
                    label="问题标题"
                    name="title"
                    rules={[{ required: true, message: '标题不能为空' }]}
                  >
                    <Input maxLength={OBSERVATION_SUMMARY_MAX_LENGTH} showCount />
                  </Form.Item>
                  <Form.Item
                    label={
                      <span className="inline-flex flex-wrap items-center gap-1">
                        问题描述
                        <Tooltip title="修改后，后续自动识别将按此描述判断（自动识别新反馈的判断依据）">
                          <Typography.Text type="warning" className="cursor-help text-xs">
                            ⓘ 修改后影响自动识别
                          </Typography.Text>
                        </Tooltip>
                      </span>
                    }
                    name="summary"
                    rules={[{ required: true, message: '描述不能为空' }]}
                  >
                    <Input.TextArea rows={3} maxLength={OBSERVATION_SUMMARY_MAX_LENGTH} showCount />
                  </Form.Item>
                  <Form.Item
                    label="关键词"
                    name="keywords"
                    extra="回车或逗号分隔添加；供自动召回与列表搜索使用"
                    rules={[{ validator: validateObservationKeywords }]}
                  >
                    <Select
                      mode="tags"
                      open={false}
                      tokenSeparators={[',', '，', '、']}
                      placeholder="输入后回车添加，如：退订、取消入口"
                      suffixIcon={null}
                      className="w-full"
                    />
                  </Form.Item>
                  {canEdit && keywordSuggestions.length ? (
                <div className="-mt-2 mb-3 flex flex-wrap items-center gap-1.5">
                  <Typography.Text type="secondary" className="text-xs">
                    建议：
                  </Typography.Text>
                  {keywordSuggestions.map((kw) => (
                    <Button
                      key={kw}
                      size="small"
                      className="!h-6 !px-2 !text-xs"
                      onClick={() => adoptKeyword(kw)}
                    >
                      + {kw}
                    </Button>
                  ))}
                </div>
              ) : null}
              <Form.Item label="备注" name="notes">
                <Input.TextArea rows={2} maxLength={2000} />
              </Form.Item>
              <Form.Item label="状态" name="status">
                <Select options={Object.entries(OBSERVATION_ISSUE_STATUS_LABELS).map(([value, label]) => ({ value, label }))} />
              </Form.Item>
              </Form>
                ) : (
                  <div className="space-y-3">
                    {[
                      { key: 'title', label: '问题标题', value: detailIssue.title || '—' },
                      { key: 'summary', label: '问题描述', value: detailIssue.summary || '—' },
                      {
                        key: 'keywords',
                        label: '关键词',
                        value: (detailIssue.payload?.keywords || []).join('、') || '—',
                        // 只读态渲染为 Tag 列表（与编辑态 Select tags 形态对齐）
                        node: (detailIssue.payload?.keywords || []).length ? (
                          <span className="flex flex-wrap gap-1">
                            {(detailIssue.payload?.keywords || []).map((kw) => (
                              <Tag key={kw} className="!m-0">{kw}</Tag>
                            ))}
                          </span>
                        ) : undefined,
                      },
                      { key: 'notes', label: '备注', value: detailIssue.payload?.notes || '—' },
                      {
                        key: 'status',
                        label: '状态',
                        value: OBSERVATION_ISSUE_STATUS_LABELS[detailIssue.status] || detailIssue.status,
                      },
                    ].map((row) => (
                      <div key={row.key}>
                        <Typography.Text type="secondary" className="mb-1 block text-xs">
                          {row.label}
                        </Typography.Text>
                        <Typography.Paragraph className="!mb-0 whitespace-pre-wrap text-[13px]">
                          {row.node || row.value}
                        </Typography.Paragraph>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* 分区二：证据与匹配历史 */}
            <div className="drawer-section-gap">
              <div className="section-title">证据与匹配历史</div>
              <div className="page-card-sm">
                <Typography.Text type="secondary" className="mb-2 block text-xs">
                  含已否决的匹配记录 · 点击工单号/评价可跳转对应详情
                </Typography.Text>
                <div className="space-y-1.5">
                  {detailLinks.map((link) => (
                    <div
                      key={link.id}
                      className="flex items-start justify-between gap-2 rounded-md border border-ink-100 p-2"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Tag>{OBSERVATION_LINK_STATUS_LABELS[link.linkStatus] || link.linkStatus}</Tag>
                          {link.recordDataSource ? (
                            <Typography.Text type="secondary" className="text-xs">
                              {DATA_SOURCE_LABELS[link.recordDataSource] || link.recordDataSource}
                            </Typography.Text>
                          ) : null}
                          {link.ticketId ? (
                            onOpenRecord ? (
                              <Button
                                type="link"
                                size="small"
                                className="!h-auto !px-0 !py-0 text-[13px]"
                                onClick={() => onOpenRecord(link)}
                              >
                                {link.ticketId}
                              </Button>
                            ) : (
                              <Typography.Text className="text-[13px]">{link.ticketId}</Typography.Text>
                            )
                          ) : onOpenRecord ? (
                            <Button
                              type="link"
                              size="small"
                              className="!h-auto !px-0 !py-0 text-[13px]"
                              onClick={() => onOpenRecord(link)}
                            >
                              评价详情
                            </Button>
                          ) : null}
                        </div>
                        {link.matchedExcerpt ? (
                          <Typography.Paragraph
                            className="!mb-0 !mt-1 text-[13px]"
                            ellipsis={{ rows: 2, tooltip: link.matchedExcerpt }}
                          >
                            {link.matchedExcerpt}
                          </Typography.Paragraph>
                        ) : null}
                        {link.matchReason ? (
                          <Typography.Text type="secondary" className="mt-1 block text-xs">
                            {OBSERVATION_LINK_SOURCE_LABELS[link.linkSource] || ''} · {link.matchReason}
                          </Typography.Text>
                        ) : null}
                      </div>
                      {canEdit && link.linkStatus === 'confirmed' ? (
                        <Popconfirm
                          title="解除此证据关联？"
                          okText="解除"
                          okButtonProps={{ danger: true }}
                          onConfirm={async () => {
                            try {
                              await detachObservationLink(link.issueId, link.id)
                              messageApi.success('已解除关联')
                              const { links } = await getObservationIssue(link.issueId)
                              setDetailLinks(links)
                              await Promise.all([reload(), loadStats()])
                            } catch (err) {
                              messageApi.error(err instanceof Error ? err.message : '解除失败')
                            }
                          }}
                        >
                          <Button size="small" type="link" danger>
                            解除
                          </Button>
                        </Popconfirm>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </AntDrawer>

      {/* 升级为举措 Modal（2026-12-10 改版）：字段对齐「添加举措」，问题标题自动写入问题列 */}
      <Modal
        title="升级为举措"
        open={promoteOpen}
        centered
        onCancel={() => { setPromoteOpen(false); setPromoteIssue(null) }}
        onOk={() => void handlePromoteSave()}
        confirmLoading={promoteSaving}
        okText="升级"
        destroyOnClose
        classNames={ACTION_FORM_MODAL_CLASS_NAMES}
        styles={ACTION_FORM_MODAL_STYLES}
      >
        <Typography.Paragraph type="secondary" className="!mb-3 !text-xs">
          升级后将创建来源为「留观问题」的举措，问题标题自动写入举措的「问题」列；
          已确认的 {promoteIssue?.occurrenceCount ?? 0} 条证据全部带入；本问题转为「已升级」。
        </Typography.Paragraph>
        <Form form={promoteForm} layout="vertical">
          <Form.Item
            name="productKey"
            label="产品"
            rules={[{ required: true, message: '请选择产品' }]}
            extra={
              promoteIssue?.productName
                ? `原问题归属：${promoteIssue.productName}（升级后举措按所选产品归档，问题本体保留原产品）`
                : undefined
            }
          >
            {/* 12-15 D1：升级可选产品（需求3）——options 同 C0 并集口径单源复用 */}
            <Select
              showSearch
              allowClear={false}
              optionFilterProp="label"
              placeholder="请选择产品"
              options={promoteProductOptions}
            />
          </Form.Item>
          <Form.Item label="问题（自动写入举措问题列，升级后可在举措详情维护）">
            <Typography.Text>{promoteIssue?.title || '—'}</Typography.Text>
          </Form.Item>
          <Form.Item
            name="content"
            label="举措内容"
            rules={[
              { required: true, message: '请输入举措内容' },
              { max: ACTION_ITEM_CONTENT_MAX_LENGTH, message: `不超过 ${ACTION_ITEM_CONTENT_MAX_LENGTH} 字` },
            ]}
          >
            <Input.TextArea rows={4} showCount maxLength={ACTION_ITEM_CONTENT_MAX_LENGTH} />
          </Form.Item>
          <Form.Item
            name="detail"
            label="举措详情（可选）"
            rules={[{ max: ACTION_ITEM_DETAIL_MAX_LENGTH, message: `不超过 ${ACTION_ITEM_DETAIL_MAX_LENGTH} 字` }]}
          >
            <Input.TextArea rows={3} showCount maxLength={ACTION_ITEM_DETAIL_MAX_LENGTH} />
          </Form.Item>
          <ActionItemRequirementLinkFields form={promoteForm} />
          {!promoteRequirementLinkEnabled ? (
            <>
              <Form.Item name="status" label="状态" initialValue="pending_evaluation" rules={[{ required: true }]}>
                <Select
                  options={getActionItemStatusSelectOptions('pending_evaluation')}
                  onChange={(status) => {
                    if (actionItemStatusRequiresEmptySchedule(status)) {
                      promoteForm.setFieldsValue({ scheduleAt: null })
                    }
                    if (actionItemStatusRequiresSchedule(status)) {
                      promoteForm.validateFields(['scheduleAt']).catch(() => {})
                    }
                  }}
                />
              </Form.Item>
              <Form.Item
                name="scheduleAt"
                label="排期时间"
                dependencies={['status']}
                rules={
                  promoteScheduleRequired
                    ? [{ required: true, message: '进行中须填写排期时间' }]
                    : []
                }
              >
                <DatePicker
                  className="w-full"
                  format="YYYY-MM-DD"
                  placeholder={
                    promoteScheduleDisabled
                      ? '当前状态无需排期'
                      : promoteScheduleRequired
                        ? '请选择排期（必填）'
                        : undefined
                  }
                  allowClear
                  disabled={promoteScheduleDisabled}
                />
              </Form.Item>
            </>
          ) : null}
        </Form>
      </Modal>
    </div>
  )
}

/**
 * 展开行内容：描述 + 证据两小节 + pending 就地三选一。
 * 独立函数避免组件内 jsx 膨胀。
 */
function detailOfExpanded(loading, links, ctx) {
  const { ticketLinks, ratingLinks, pendingLinks, canEdit, onReview, onDetach, onOpenRecord } = ctx
  if (loading) return <Typography.Text type="secondary">证据加载中…</Typography.Text>
  if (!links.length) return <Typography.Text type="secondary">暂无证据</Typography.Text>

  const renderLinkRow = (link) => (
    <div
      key={link.id}
      className="flex items-center justify-between gap-2 rounded-md border border-ink-100 p-2"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {link.ticketId ? (
            onOpenRecord ? (
              <Button size="small" type="link" className="!px-0" onClick={() => onOpenRecord(link)}>
                {link.ticketId}
              </Button>
            ) : (
              <Typography.Text className="text-xs">{link.ticketId}</Typography.Text>
            )
          ) : null}
          <Typography.Text type="secondary" className="text-xs">
            {DATA_SOURCE_LABELS[link.recordDataSource] || ''}
          </Typography.Text>
          {link.matchConfidence ? (
            <Tag color={CONFIDENCE_TAG_COLOR[link.matchConfidence]} className="!m-0">
              {link.matchConfidence}
            </Tag>
          ) : null}
        </div>
        {link.matchedExcerpt ? (
          <Typography.Text className="mt-0.5 block truncate text-xs">
            {link.matchedExcerpt}
          </Typography.Text>
        ) : null}
      </div>
      {canEdit && link.linkStatus === 'confirmed' ? (
        <Button size="small" type="link" danger onClick={() => void onDetach(link)}>
          解除
        </Button>
      ) : null}
    </div>
  )

  return (
    <>
      {pendingLinks.length ? (
        <div>
          <Typography.Text type="secondary" className="mb-1 block text-xs">
            待复核建议（{pendingLinks.length}）
          </Typography.Text>
          {pendingLinks.map((link) => (
            <div key={link.id} className="mb-1.5 rounded-md border border-amber-200 bg-amber-50/60 p-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {link.matchConfidence ? (
                  <Tag color={CONFIDENCE_TAG_COLOR[link.matchConfidence]} className="!m-0">
                    {link.matchConfidence}
                  </Tag>
                ) : null}
                <Typography.Text className="text-xs">{link.matchedExcerpt || '—'}</Typography.Text>
              </div>
              {link.matchReason ? (
                <Typography.Text type="secondary" className="mt-0.5 block text-xs">
                  理由：{link.matchReason}
                </Typography.Text>
              ) : null}
              <Space size="small" className="mt-1.5">
                <Button size="small" type="primary" onClick={() => void onReview(link, 'confirm')}>
                  确认关联
                </Button>
                <Button size="small" onClick={() => void onReview(link, 'dismiss')}>
                  不纳入
                </Button>
              </Space>
            </div>
          ))}
        </div>
      ) : null}

      <div>
        <Typography.Text type="secondary" className="mb-1 block text-xs">
          工单证据（{ticketLinks.length}）
        </Typography.Text>
        <div className="space-y-1.5">
          {ticketLinks.length ? ticketLinks.map(renderLinkRow) : (
            <Typography.Text type="secondary" className="text-xs">—</Typography.Text>
          )}
        </div>
      </div>

      <div>
        <Typography.Text type="secondary" className="mb-1 block text-xs">
          评价证据（{ratingLinks.length}）
        </Typography.Text>
        <div className="space-y-1.5">
          {ratingLinks.length ? ratingLinks.map(renderLinkRow) : (
            <Typography.Text type="secondary" className="text-xs">—</Typography.Text>
          )}
        </div>
      </div>
    </>
  )
}
