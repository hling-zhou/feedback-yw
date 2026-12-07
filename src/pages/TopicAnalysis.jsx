import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import {
  Alert,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Space,
  Spin,
  Tabs,
  Tag,
  Typography,
} from 'antd'
import { DeleteOutlined, MinusOutlined, PlusOutlined } from '@ant-design/icons'
import { PageHeader } from './Dashboard.shared.jsx'
import InsightPeriodPicker from '../components/InsightPeriodPicker.jsx'
import TopicRecommendPanel from '../components/topicAnalysis/TopicRecommendPanel.jsx'
import { useAuth } from '../context/AuthContext.jsx'
import { useInsights } from '../context/InsightsContext.jsx'
import { useAppMessage } from '../hooks/useAppMessage.js'
import { listActionItems } from '../lib/actionItemClient.js'
import { formatLocalDateTime } from '../lib/dateTimeDisplay.js'
import { apiFetch } from '../lib/apiClient.js'
import {
  TOPIC_ANALYSIS_DEMO_LABEL,
  TOPIC_ORIGIN_LABELS,
  TOPIC_REPORT_STATUS_LABELS,
  TOPIC_TYPE_LABELS,
  TOPIC_TYPES,
  topicReportStatus,
} from '../lib/topicAnalysis/constants.js'
import {
  applyUnresolvedOverlay,
  topicFromUserQuery,
  topRecommendCards,
} from '../lib/topicAnalysis/recommendTopics.js'
import {
  buildRecommendCacheKey,
  loadRecommendCache,
  recommendCacheMatches,
} from '../lib/topicAnalysis/recommendCache.js'
import {
  customTopicQueryHint,
  customTopicTypeMismatch,
  parseTopicLabelList,
  topicForPersist,
  topicLabelListFromInput,
  topicLabelListToInput,
  topicRequestErrorMessage,
} from '../lib/topicAnalysis/customTopic.js'
import { interpretCustomTopic, applyInterpretationToTopic } from '../lib/topicAnalysis/interpretTopic.js'
import { formatTopicMatchLayers } from '../lib/topicAnalysis/matchQuery.js'
import {
  canDeleteTopicReport,
  isOwnTopicActor,
  sortTopicReportsForViewer,
  topicActorFromUser,
  topicReportCreatedByLabel,
  topicReportUpdatedByLabel,
} from '../lib/topicAnalysis/reportActors.js'
import { isTopicReportJobRunning, runTopicReportJob } from '../lib/topicAnalysis/generateJob.js'
import { buildBrowserTracedCustomerIndex } from '../lib/topicAnalysis/tracedCustomers.js'
import {
  createTopicReport,
  deleteTopicReport,
  findReportByRecommendationId,
  loadTopicReports,
  mergeTopicReports,
  saveTopicReport,
} from '../lib/topicAnalysis/store.js'
import {
  buildRollingMonthPeriod,
  loadRecordsForTopicPeriod,
  periodFromSnapshot,
  snapshotPeriod,
} from '../lib/topicAnalysis/period.js'

export default function TopicAnalysis() {
  const { adapter, settings, storageReady } = useInsights()
  const { user } = useAuth()
  const actor = topicActorFromUser(user)
  const message = useAppMessage()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = searchParams.get('tab') === 'reports' ? 'reports' : 'recommend'

  const rollingPeriod = useMemo(() => buildRollingMonthPeriod(), [])
  const [records, setRecords] = useState([])
  const [recordsLoading, setRecordsLoading] = useState(true)
  const [recommendRefreshing, setRecommendRefreshing] = useState(false)
  const [reports, setReports] = useState([])
  const [reportsLoading, setReportsLoading] = useState(true)
  const recordsRef = useRef([])
  recordsRef.current = records
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const recommendRunRef = useRef(0)
  const recommendMountedRef = useRef(true)
  const [typeFilter, setTypeFilter] = useState('all')
  const [adoptingId, setAdoptingId] = useState(null)
  const [deletingId, setDeletingId] = useState(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [customType, setCustomType] = useState('common_issue')
  const [customQuery, setCustomQuery] = useState('')
  const [customPeriod, setCustomPeriod] = useState(() => rollingPeriod)
  const [createStep, setCreateStep] = useState('input')
  const [interpreting, setInterpreting] = useState(false)
  const [interpretation, setInterpretation] = useState(null)
  const [cards, setCards] = useState([])
  const [llmPolishing, setLlmPolishing] = useState(false)
  const [llmPolished, setLlmPolished] = useState(false)
  // 12-06 拍板：面板透出生成时间（缓存 savedAt）——用户可辨识推荐的新鲜度
  const [recommendGeneratedAt, setRecommendGeneratedAt] = useState(null)

  useEffect(() => {
    if (!adapter || !storageReady) return undefined
    let cancelled = false
    setReportsLoading(true)
    void loadTopicReports(adapter).then((next) => {
      if (cancelled) return
      setReports((prev) => mergeTopicReports(next, prev))
    }).catch((err) => {
      if (!cancelled) message.error(topicRequestErrorMessage(err, '专题报告加载失败'))
    }).finally(() => {
      if (!cancelled) setReportsLoading(false)
    })
    return () => { cancelled = true }
  }, [adapter, storageReady, message])

  /**
   * 12-04 拍板：推荐专题改服务端每月 1 号 0 点自动生成（topicRecommendScheduler），
   * 前端只读缓存呈现——不再在页面现算（原「进页拉 9 月明细 + 规则推荐 + LLM polish」
   * 耗时几十秒）。force=false 只读缓存；force=true 调服务端手动触发接口（管理员），
   * 页面轮询 status 呈现。
   */
  const runRecommend = useCallback(async ({ force = false } = {}) => {
    if (!adapter || !storageReady) return
    const runId = ++recommendRunRef.current
    const isCurrent = () => recommendRunRef.current === runId
    const canSet = () => isCurrent() && recommendMountedRef.current
    const toMonth = rollingPeriod.customToMonth || rollingPeriod.endDate?.slice(0, 7) || ''
    const key = buildRecommendCacheKey({ toMonth })

    if (canSet()) {
      setRecordsLoading(true)
      setLlmPolishing(false)
      setLlmPolished(false)
      setRecommendGeneratedAt(null)
      if (force) setRecommendRefreshing(true)
    }

    const overlayAndSet = (nextCards, items) => {
      if (canSet()) setCards(applyUnresolvedOverlay(topRecommendCards(nextCards), items))
    }

    try {
      const [actionResult, cached] = await Promise.all([
        listActionItems({ statuses: 'pending_evaluation,in_progress,suspended', limit: 80 }).catch(() => ({ items: [] })),
        loadRecommendCache(adapter).catch(() => null),
      ])
      if (!isCurrent()) return
      const items = actionResult?.items || []
      if (recommendCacheMatches(cached, key)) {
        if (canSet()) {
          setRecords([])
          overlayAndSet(cached.cards, items)
          setLlmPolished(Boolean(cached.llmPolished))
          setRecommendGeneratedAt(cached.savedAt || null)
          setLlmPolishing(false)
          setRecordsLoading(false)
          setRecommendRefreshing(false)
        }
        return
      }

      // 缓存缺失/过期：不再前端现算——提示走服务端生成链路
      if (canSet()) {
        setRecords([])
        setCards([])
        setRecordsLoading(false)
        setRecommendRefreshing(false)
        message.info('专题推荐由系统每月 1 号自动生成，当前缓存暂不可用。可点击「刷新推荐」请求服务端立即生成。')
      }
    } catch (err) {
      if (!isCurrent()) return
      if (canSet()) {
        setRecords([])
        setCards([])
        message.error(topicRequestErrorMessage(err, '专题推荐数据加载失败'))
        setLlmPolishing(false)
      }
    } finally {
      if (canSet()) {
        setRecordsLoading(false)
        setRecommendRefreshing(false)
      }
    }
  }, [adapter, message, rollingPeriod, storageReady])

  /** 「刷新推荐」按钮：请求服务端手动触发生成（管理员能力，异步），轮询 status 直到完成再读缓存 */
  const handleServerRegenerate = useCallback(async () => {
    let accepted = false
    try {
      await apiFetch('/api/topic-recommend/regenerate', { method: 'POST' })
      accepted = true
      message.success('已请求服务端生成，进行中（含 LLM 润色约需数分钟），完成后自动呈现')
    } catch (err) {
      if (err?.status === 409) {
        message.info('已有一次生成在进行中，请稍候…')
        accepted = true // 继续轮询等它完成
      } else if (err?.status === 403) {
        message.error('需要管理员权限才能触发服务端生成')
        return
      } else {
        message.error(`请求生成失败：${err?.message || err}`)
        return
      }
    }
    if (!accepted) return
    // 轮询 status：manualInflight=false 时重新读缓存（最长约 5 分钟）
    for (let i = 0; i < 60; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5000))
      try {
        const status = await apiFetch('/api/topic-recommend/status')
        if (!status?.manualInflight) break
      } catch { /* 服务抖动继续轮询 */ }
    }
    void runRecommend({ force: false })
  }, [message, runRecommend])

  useEffect(() => {
    recommendMountedRef.current = true
    void runRecommend({ force: false })
    return () => {
      recommendMountedRef.current = false
    }
  }, [runRecommend])

  const generatingKey = reports
    .filter((item) => topicReportStatus(item) === 'generating')
    .map((item) => item.id)
    .join(',')

  const visibleReports = useMemo(
    // 12-07 失效排后拍板：LLM 来源报告对照当前聚题缓存判活跃——失效（来源卡
    // 已不在缓存）整组沉底；custom/规则来源不参与判定。cards 空态（缓存未载）
    // 时不传集合 = 全活跃，避免缓存加载前误沉底。
    () => sortTopicReportsForViewer(
      reports,
      user,
      cards.length ? new Set(cards.map((card) => String(card.id || ''))) : undefined,
    ),
    [reports, user, cards],
  )

  useEffect(() => {
    if (!adapter || !storageReady || !generatingKey) return undefined
    let cancelled = false
    const startJobs = async (list) => {
      // 12-07 Wave0 T2.1：报告链与推荐链同口径渠道排噪（tracedIndex 注入）——
      // 每轮 generating 批次建一次索引，批内共享
      const tracedIndex = await buildBrowserTracedCustomerIndex(adapter)
      for (const report of list) {
        if (topicReportStatus(report) !== 'generating' || isTopicReportJobRunning(report.id)) continue
        void runTopicReportJob({
          adapter,
          settings,
          report,
          records: report.origin === 'recommended' ? recordsRef.current : undefined,
          tracedIndex,
        }).then((next) => {
          if (!next?.id || cancelled) return
          setReports((prev) => mergeTopicReports([next], prev))
          if (next.status === 'failed' && next.error) message.error(next.error)
        })
      }
    }
    void loadTopicReports(adapter).then((list) => {
      if (cancelled || !Array.isArray(list)) return
      setReports((prev) => mergeTopicReports(list, prev))
      void startJobs(list)
    })
    const timer = setInterval(() => {
      void loadTopicReports(adapter).then((next) => {
        if (cancelled || !Array.isArray(next)) return
        setReports((prev) => mergeTopicReports(next, prev))
      })
    }, 2000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [adapter, generatingKey, message, settings, storageReady])

  const enqueueReportJob = useCallback(async (report) => {
    const queued = { ...report, status: 'generating', brief: report.brief || null, error: '' }
    const list = await saveTopicReport(adapter, queued)
    setReports((prev) => mergeTopicReports(list, prev))
    setSearchParams({ tab: 'reports' }, { replace: true })
    message.info('报告生成中，可在「专题报告」查看进度')
    return queued
  }, [adapter, message, setSearchParams])

  const handleAdopt = useCallback(async (card) => {
    const existing = findReportByRecommendationId(reports, card.id)
      || (card.mergeIds || []).map((id) => findReportByRecommendationId(reports, id)).find(Boolean)
    if (existing) {
      if (topicReportStatus(existing) === 'generating') {
        setSearchParams({ tab: 'reports' }, { replace: true })
        message.info('该专题正在生成中')
        return
      }
      navigate(`/topics/${existing.id}`)
      return
    }
    setAdoptingId(card.id)
    try {
      const period = snapshotPeriod(rollingPeriod)
      await enqueueReportJob(createTopicReport({
        title: card.title,
        type: card.type,
        origin: 'recommended',
        period,
        topic: topicForPersist(card),
        brief: null,
        supplements: [],
        sourceRecommendationId: card.id,
        status: 'generating',
        createdBy: actor,
      }))
    } catch (err) {
      message.error(topicRequestErrorMessage(err, '纳入分析失败'))
    } finally {
      setAdoptingId(null)
    }
  }, [actor, enqueueReportJob, message, navigate, reports, rollingPeriod, setSearchParams])

  const handleDeleteReport = useCallback(async (report) => {
    if (!adapter || !canDeleteTopicReport(report, user)) {
      message.warning('无权删除该报告')
      return
    }
    setDeletingId(report.id)
    try {
      const list = await deleteTopicReport(adapter, report.id)
      setReports(list)
      message.success('已删除专题报告')
    } catch (err) {
      message.error(topicRequestErrorMessage(err, '删除失败'))
    } finally {
      setDeletingId(null)
    }
  }, [adapter, message, user])

  const handleCreate = useCallback(async () => {
    if (!interpretation) {
      message.warning('请先理解并确认范围')
      return
    }
    const topic = applyInterpretationToTopic(
      topicFromUserQuery(customQuery, { type: customType }),
      {
        ...interpretation,
        products: parseTopicLabelList(interpretation.products),
        keywordLayers: (interpretation.keywordLayers || []).map((layer) => parseTopicLabelList(layer)),
      },
    )
    if (!topic) {
      message.warning('请输入专题名称或关键词')
      return
    }
    if (customType === 'customer' && !String(interpretation.customerName || '').trim() && !String(interpretation.customerCode || '').trim()) {
      message.warning('请确认客户名称或集团客户编码')
      return
    }
    if (!customPeriod) {
      message.warning('请指定分析周期')
      return
    }
    setCreating(true)
    try {
      await enqueueReportJob(createTopicReport({
        title: topic.title,
        type: topic.type,
        origin: 'custom',
        period: snapshotPeriod(customPeriod),
        topic: topicForPersist(topic),
        brief: null,
        supplements: [],
        status: 'generating',
        createdBy: actor,
      }))
      setCreateOpen(false)
      setCustomQuery('')
      setCreateStep('input')
      setInterpretation(null)
    } catch (err) {
      message.error(topicRequestErrorMessage(err, '新建专题失败'))
    } finally {
      setCreating(false)
    }
  }, [actor, customPeriod, customQuery, customType, enqueueReportJob, interpretation, message])

  const openCreateModal = useCallback(() => {
    setCustomType('common_issue')
    setCustomQuery('')
    setCustomPeriod(rollingPeriod)
    setCreateStep('input')
    setInterpretation(null)
    setCreateOpen(true)
  }, [rollingPeriod])

  const handleInterpret = useCallback(async () => {
    const text = customQuery.trim()
    if (!text) {
      message.warning('请输入专题名称、关键词或一段描述')
      return
    }
    if (!customPeriod) {
      message.warning('请指定分析周期')
      return
    }
    setInterpreting(true)
    try {
      const next = await interpretCustomTopic({ query: text, type: customType, settings })
      setInterpretation(next)
      setCreateStep('confirm')
    } catch (err) {
      message.error(topicRequestErrorMessage(err, '理解专题失败'))
    } finally {
      setInterpreting(false)
    }
  }, [customPeriod, customQuery, customType, message, settings])

  const isCustomerTopic = customType === 'customer'

  return (
    <div className="space-y-4">
      <PageHeader
        title={
          <span>
            专题分析
            <Tag color="orange" className="ml-2 align-middle">{TOPIC_ANALYSIS_DEMO_LABEL}</Tag>
          </span>
        }
        desc="系统从近 6 个月反馈中识别值得深入的专题；纳入分析或新建后生成报告。"
        action={tab === 'reports' ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>
            新建专题
          </Button>
        ) : null}
      />

      <Alert
        type="info"
        showIcon
        message="数据口径说明"
        description={`推荐数据固定近 6 个月（${rollingPeriod.label}）：对比近期 3 个月与更早 3 个月的条数与负向占比，识别「近期加重 / 收敛」信号。用后即评跳过满分好评（10 分且无负面反馈）；非回访渠道仅保留已溯源客户的记录。新建专题时才可选周期，不影响工作台洞察周期。`}
      />

      <Tabs
        className="[&_.ant-tabs-tab]:text-[14px] [&_.ant-tabs-tab]:font-bold [&_.ant-tabs-tab-btn]:text-[14px] [&_.ant-tabs-tab-btn]:font-bold"
        activeKey={tab}
        onChange={(value) => setSearchParams(value === 'reports' ? { tab: 'reports' } : {}, { replace: true })}
        items={[
          {
            key: 'recommend',
            label: '系统推荐专题',
            children: (
              <TopicRecommendPanel
                cards={cards}
                reports={reports}
                loading={recordsLoading && cards.length === 0}
                refreshing={recommendRefreshing}
                adoptingId={adoptingId}
                typeFilter={typeFilter}
                onTypeFilter={setTypeFilter}
                onAdopt={handleAdopt}
                onRefresh={() => void handleServerRegenerate()}
                llmPolishing={llmPolishing}
                llmPolished={llmPolished}
                generatedAt={recommendGeneratedAt}
              />
            ),
          },
          {
            key: 'reports',
            label: `专题报告${visibleReports.length ? `(${visibleReports.length})` : ''}`,
            children: reportsLoading && visibleReports.length === 0 ? (
              <div className="py-12 text-center"><Spin /></div>
            ) : visibleReports.length === 0 ? (
              <Empty
                description="还没有专题报告。可从系统推荐纳入，或新建一个专题。"
                extra={(
                  <Space>
                    <Button onClick={() => setSearchParams({}, { replace: true })}>查看系统推荐</Button>
                    <Button type="primary" onClick={openCreateModal}>新建专题</Button>
                  </Space>
                )}
              />
            ) : (
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {visibleReports.map((report) => {
                  const status = topicReportStatus(report)
                  const createdLabel = topicReportCreatedByLabel(report, user)
                  const updatedLabel = topicReportUpdatedByLabel(report, user)
                  const mine = isOwnTopicActor(report.createdBy, user)
                  const canDelete = canDeleteTopicReport(report, user)
                  return (
                  <div
                    key={report.id}
                    className="page-card-sm"
                  >
                    <div className="page-card-header">
                      <span className="page-card-title">{report.title}</span>
                      <div>
                        <Space size={8}>
                          {canDelete ? (
                            <Popconfirm
                              title="确定删除该专题报告？"
                              description="删除后无法恢复。"
                              okText="删除"
                              okButtonProps={{ danger: true }}
                              cancelText="取消"
                              onConfirm={() => void handleDeleteReport(report)}
                            >
                              <Button
                                type="link"
                                size="small"
                                danger
                                className="!px-0"
                                icon={<DeleteOutlined />}
                                loading={deletingId === report.id}
                              >
                                删除
                              </Button>
                            </Popconfirm>
                          ) : null}
                          <Link to={`/topics/${report.id}`}>{status === 'generating' ? '查看进度' : '进入详情'}</Link>
                        </Space>
                      </div>
                    </div>
                    <Space wrap size={4}>
                      <Tag>{TOPIC_TYPE_LABELS[report.type] || report.type}</Tag>
                      <Tag>{TOPIC_ORIGIN_LABELS[report.origin] || report.origin}</Tag>
                      {/* 12-07 失效标记：LLM 来源报告对照当前缓存卡判活跃——来源卡已被重聚类替换 */}
                      {String(report.sourceRecommendationId || '').startsWith('llm:')
                        && cards.length
                        && !cards.some((card) => String(card.id || '') === String(report.sourceRecommendationId || '')) ? (
                        <Tag color="default" className="!text-ink-400">来源推荐已失效</Tag>
                      ) : null}
                      <Tag color={mine ? 'blue' : undefined}>{createdLabel}</Tag>
                      {status === 'generating' ? <Tag color="processing">{TOPIC_REPORT_STATUS_LABELS.generating}</Tag> : null}
                      {status === 'failed' ? <Tag color="error">{TOPIC_REPORT_STATUS_LABELS.failed}</Tag> : null}
                    </Space>
                    <p className="mt-2 text-xs text-ink-500">
                      {report.period?.label || '未指定周期'}
                      {' · '}
                      补充 {(report.supplements || report.brief?.supplements || []).length} 份
                      {updatedLabel ? ` · ${updatedLabel}` : ''}
                    </p>
                    {status === 'generating' ? (
                      <Typography.Text type="secondary" className="text-xs">正在后台生成…</Typography.Text>
                    ) : status === 'failed' ? (
                      <Typography.Text type="danger" className="text-xs">{report.error || '生成失败，可进入详情重试'}</Typography.Text>
                    ) : (
                      <Typography.Text type="secondary" className="text-xs">
                        更新于 {formatLocalDateTime(report.updatedAt || '')}
                      </Typography.Text>
                    )}
                  </div>
                  )
                })}
              </div>
            ),
          },
        ]}
      />

      <Modal
        title={createStep === 'confirm' ? '确认分析对象与范围' : '新建专题'}
        open={createOpen}
        width={640}
        onCancel={() => {
          setCreateOpen(false)
          setCreateStep('input')
          setInterpretation(null)
        }}
        destroyOnHidden
        footer={(
          <Space>
            {createStep === 'confirm' ? (
              <Button onClick={() => setCreateStep('input')}>返回修改</Button>
            ) : (
              <Button onClick={() => {
                setCreateOpen(false)
                setCreateStep('input')
                setInterpretation(null)
              }}
              >
                取消
              </Button>
            )}
            <Button
              type="primary"
              loading={creating || interpreting}
              onClick={() => {
                if (createStep === 'confirm') void handleCreate()
                else void handleInterpret()
              }}
            >
              {createStep === 'confirm' ? '确认并生成报告' : '理解并确认范围'}
            </Button>
          </Space>
        )}
      >
        {createStep === 'confirm' && interpretation ? (
          <div className="space-y-3">
            <Alert
              type="info"
              showIcon
              message={interpretation.source === 'llm' ? '以下是系统对这段话的理解，请核对后生成。' : '未调用大模型，以下为规则拆解，可直接改。'}
              description={interpretation.interpretation}
            />
            <p className="text-sm text-ink-600">{interpretation.scopeNote}</p>
            {(interpretation.questions || []).map((question) => (
              <Alert key={question} type="warning" showIcon message={question} />
            ))}
            <Form layout="vertical">
              <Form.Item label="报告标题">
                <Input
                  value={interpretation.title}
                  onChange={(event) => setInterpretation((prev) => ({ ...prev, title: event.target.value }))}
                />
              </Form.Item>
              {isCustomerTopic ? (
                <>
                  <Form.Item label="客户名称" extra="匹配按名称或集团客户编码精确匹配（编码优先）。">
                    <Input
                      value={interpretation.customerName || ''}
                      onChange={(event) => setInterpretation((prev) => ({ ...prev, customerName: event.target.value }))}
                      placeholder="例如 甲公司"
                    />
                  </Form.Item>
                  <Form.Item label="集团客户编码（可选）">
                    <Input
                      value={interpretation.customerCode || ''}
                      onChange={(event) => setInterpretation((prev) => ({ ...prev, customerCode: event.target.value }))}
                      placeholder="例如 C001"
                    />
                  </Form.Item>
                </>
              ) : (
                <>
                  <Form.Item label="产品（可改，多个用顿号分隔）" extra="只分析「产品与规格」中已开启分析的产品；未开启的产品不进专题。">
                    <Input
                      value={topicLabelListToInput(interpretation.products)}
                      onChange={(event) => setInterpretation((prev) => ({
                        ...prev,
                        products: topicLabelListFromInput(event.target.value),
                      }))}
                      placeholder="例如 弹性公网IP、云主机"
                    />
                  </Form.Item>
                  <Form.Item label="问题对象">
                    <Input
                      value={interpretation.problem}
                      onChange={(event) => setInterpretation((prev) => ({ ...prev, problem: event.target.value }))}
                    />
                  </Form.Item>
                  <Form.Item
                    label="匹配条件"
                    extra="同一层内多个词为「或」，层与层为「且」。可增删层。例如「配额」且（「申请」或「不足」）。"
                  >
                    <div className="space-y-2">
                      {(interpretation.keywordLayers?.length ? interpretation.keywordLayers : [['']]).map((layer, index) => (
                        <div key={`layer-${index}`}>
                          {index > 0 ? <div className="py-1 text-xs text-ink-500">且</div> : null}
                          <Space.Compact className="w-full">
                            <Input
                              value={topicLabelListToInput(layer)}
                              onChange={(event) => setInterpretation((prev) => {
                                const next = [...(prev.keywordLayers?.length ? prev.keywordLayers : [['']])]
                                next[index] = topicLabelListFromInput(event.target.value)
                                return { ...prev, keywordLayers: next, keywords: next.flat() }
                              })}
                              placeholder={index === 0 ? '本层词用顿号分隔，命中任一即可' : '本层任一命中即可'}
                            />
                            <Button
                              icon={<MinusOutlined />}
                              disabled={(interpretation.keywordLayers || []).length <= 1}
                              onClick={() => setInterpretation((prev) => {
                                const next = (prev.keywordLayers || []).filter((_, layerIndex) => layerIndex !== index)
                                return { ...prev, keywordLayers: next.length ? next : [['']], keywords: next.flat() }
                              })}
                            />
                          </Space.Compact>
                        </div>
                      ))}
                      <Button
                        type="link"
                        size="small"
                        className="px-0"
                        icon={<PlusOutlined />}
                        onClick={() => setInterpretation((prev) => ({
                          ...prev,
                          keywordLayers: [...(prev.keywordLayers?.length ? prev.keywordLayers : [['']]), ['']],
                        }))}
                      >
                        添加一层（且）
                      </Button>
                      {formatTopicMatchLayers(interpretation.keywordLayers) ? (
                        <p className="text-xs text-ink-500">
                          当前规则：{formatTopicMatchLayers([
                            ...(parseTopicLabelList(interpretation.products).length ? [parseTopicLabelList(interpretation.products)] : []),
                            ...(interpretation.keywordLayers || []),
                          ])}
                        </p>
                      ) : null}
                    </div>
                  </Form.Item>
                </>
              )}
            </Form>
          </div>
        ) : (
          <Form layout="vertical">
            <Form.Item label="专题类型" extra={customTopicQueryHint(customType)}>
              <Segmented
                block
                value={customType}
                onChange={(value) => {
                  setCustomType(value)
                  setCreateStep('input')
                  setInterpretation(null)
                }}
                options={TOPIC_TYPES.map((type) => ({ label: TOPIC_TYPE_LABELS[type], value: type }))}
              />
            </Form.Item>
            <Form.Item
              label="名称、关键词或一段描述"
              required
              validateStatus={customTopicTypeMismatch(customType, customQuery) ? 'warning' : undefined}
              help={customTopicTypeMismatch(customType, customQuery) || '可以写一段话，下一步会给出理解结果供你确认。'}
            >
              <Input.TextArea
                rows={4}
                placeholder={isCustomerTopic
                  ? '例如：甲公司最近投诉很多，想看看这家客户近几个月怎么了。也可只填名称或编码。'
                  : '例如：最近弹性公网IP晚上高峰带宽经常被限制，客户反复反馈，想看看是不是限速问题。'}
                value={customQuery}
                onChange={(event) => setCustomQuery(event.target.value)}
              />
            </Form.Item>
            <Form.Item label="分析周期" required extra="只作用于本专题，不会改工作台的洞察周期。">
              <InsightPeriodPicker
                compact
                showHint={false}
                value={customPeriod?.id || null}
                onChange={(_id, period) => setCustomPeriod(period || periodFromSnapshot(null))}
              />
            </Form.Item>
          </Form>
        )}
      </Modal>
    </div>
  )
}
