import {
  Alert,
  Button,
  DatePicker,
  Drawer,
  Form,
  Input,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd'
import {
  ACTION_ITEM_CONTENT_MAX_LENGTH,
  ACTION_ITEM_DETAIL_MAX_LENGTH,
  resolveActionItemProductDisplayName,
} from '../../domain/actionItem.js'
import { DATA_SOURCE_LABELS } from '../../domain/enums.js'
import {
  formatActionItemUpdatedAtDisplay,
  formatActionItemUpdatedByDisplay,
  formatActionItemUpdatedByLine,
} from '../../domain/actionItemRevision.js'
import { ACTION_ITEM_DRAWER_WIDTH } from '../../constants/appLayout.js'
import { resolveJourneyDisplay } from '../../domain/actionItemDisplay.js'
import { formatLocalDate } from '../../lib/dateTimeDisplay.js'
import ActionItemRequirementLinkFields from './ActionItemRequirementLinkFields.jsx'
import ActionItemStatusTag from '../tags/ActionItemStatusTag.jsx'
import LinkedTicketsInlineList from './LinkedTicketsInlineList.jsx'
import PostUseLinkedSourceList from './PostUseLinkedSourceList.jsx'
import PostUseProblemFaces from './PostUseProblemFaces.jsx'
import { buildPostUseActionProblemScope } from '../../domain/postUseActionProblemScope.js'
import ActionProblemScopePanel from './ActionProblemScopePanel.jsx'
import { buildActionProblemScope } from '../../domain/actionProblemScope.js'
import { useEffect, useMemo, useState } from 'react'
import { getObservationIssue } from '../../lib/observationClient.js'
import { listPostUseActionSources } from '../../lib/postUseActionClient.js'
import { listFailureGroupsByActionId } from '../../lib/patrolClient.js'
import PatrolLinkedFailureGroups from './PatrolLinkedFailureGroups.jsx'
import GeneralizationUpgradeModal, {
  useActionGeneralizations,
} from '../generalization/GeneralizationUpgradeModal.jsx'
import { useNavigate } from 'react-router-dom'

/** @typedef {import('../../domain/actionItem.js').ActionItem} ActionItem */
/** @typedef {import('../../domain/actionItem.js').ActionItemStatus} ActionItemStatus */

/**
 * @param {{ item: ActionItem | null; productNameByKey?: Map<string, string>; requirementLinked?: boolean }} props
 */
function ActionItemDrawerTitle({ item, productNameByKey, requirementLinked }) {
  if (!item) return <span>举措详情</span>
  const product =
    resolveActionItemProductDisplayName(item, productNameByKey) || '未指定产品'
  const status = requirementLinked ? item.derivedStatus : item.status
  return (
    <div className="flex w-full min-w-0 flex-col gap-1 pr-6">
      <span className="text-base font-semibold leading-none">举措详情</span>
      <div className="flex min-w-0 items-center gap-2">
        <Typography.Text type="secondary" className="min-w-0 text-xs" ellipsis={{ tooltip: product }}>
          {product}
        </Typography.Text>
        {status ? (
          <ActionItemStatusTag status={status} />
        ) : requirementLinked ? (
          <Tag className="!m-0">待同步</Tag>
        ) : null}
      </div>
    </div>
  )
}

/**
 * @param {Object} props
 * @param {ActionItem | null} props.item
 * @param {boolean} props.open
 * @param {() => void} props.onClose
 * @param {import('antd').FormInstance} props.form
 * @param {boolean} props.canEdit
 * @param {boolean} props.locked
 * @param {boolean} props.requirementLinked
 * @param {boolean} props.coreFieldsLocked
 * @param {boolean} props.scheduleDisabled
 * @param {boolean} props.scheduleRequired
 * @param {{ value: ActionItemStatus; label: string }[]} props.statusOptions
 * @param {false | 'own_task' | 'other'} props.stale
 * @param {() => void} props.onReloadStale
 * @param {boolean} props.saving
 * @param {() => void} props.onSave
 * @param {(enabled: boolean) => void} props.onRequirementLinkModeChange
 * @param {(status: ActionItemStatus) => void} props.onStatusChange
 * @param {Map<string, import('../../lib/types.js').FeedbackRecord>} [props.feedbackByTicketId]
 * @param {(ticketId: string) => void} [props.onOpenTicket]
 * @param {(issueId: string) => void} [props.onOpenGeneralization] - 已升级列表点标题 → 宿主叠加打开举一反三详情抽屉（11-04 拍板：抽屉一律叠加不跳转）
 * @param {Map<string, string>} [props.productNameByKey]
 * @param {string[]} [props.linkedTicketIds]
 */
export default function ActionItemDrawer({
  item,
  open,
  onClose,
  form,
  canEdit,
  locked,
  requirementLinked,
  coreFieldsLocked,
  scheduleDisabled,
  scheduleRequired,
  statusOptions,
  stale,
  onReloadStale,
  saving,
  onSave,
  onRequirementLinkModeChange,
  onStatusChange,
  feedbackByTicketId,
  onOpenTicket,
  onOpenGeneralization,
  productNameByKey,
  linkedTicketIds = [],
}) {

  // 留观证据（F-合并方案）：source=observation 的举措在分区 4 展示留观问题的分源证据
  const [observationLinks, setObservationLinks] = useState(
    /** @type {import('../../domain/observationIssue.js').ObservationIssueLink[]} */ ([]),
  )
  // 留观问题本体（2026-12-10 改版）：升级后 content 不再是问题标题，标题/描述从 issue 实时取
  const [observationIssue, setObservationIssue] = useState(
    /** @type {import('../../domain/observationIssue.js').ObservationIssue | null} */ (null),
  )
  const observationIssueId = item?.source === 'observation' ? item.promotedFromObservation?.issueId : null
  useEffect(() => {
    let cancelled = false
    if (!observationIssueId) {
      setObservationLinks([])
      setObservationIssue(null)
      return undefined
    }
    getObservationIssue(observationIssueId)
      .then(({ issue, links }) => {
        if (cancelled) return
        setObservationLinks(links || [])
        setObservationIssue(issue || null)
      })
      .catch(() => {
        if (!cancelled) {
          setObservationLinks([])
          setObservationIssue(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [observationIssueId])

  // 关联溯源/回访（11-27 需求）：用后即评举措的关联反馈在 post_use_jira_items /
  // post_use_visit_records_v1 两实体上，与 linkedTicketIds（工单）是两条数据链。
  // 取数上提到抽屉单次 fetch（与列表「关联反馈」单元格 LinkedTicketsCell 同一数据源：回访/溯源关联链，
  // 列表走批量接口、抽屉走单条接口），
  // 传 rows 给纯展示组件——标题数量与列表「N 条关联」同源，消灭"列表有数量、抽屉为空"。
  // 12-21 跨档关联同步：回访/溯源可关联任意档举措，非巡检档均取（巡检档关联的是失败组）。
  const [postUseSources, setPostUseSources] = useState({ traces: [], visits: [] })
  const postUseLinkedCount = postUseSources.traces.length + postUseSources.visits.length
  useEffect(() => {
    let cancelled = false
    if (!open || item?.source === 'api_patrol' || !item?.id) {
      setPostUseSources({ traces: [], visits: [] })
      return undefined
    }
    listPostUseActionSources(item.id)
      .then((res) => {
        if (cancelled) return
        setPostUseSources({ traces: res?.traces || [], visits: res?.visits || [] })
      })
      .catch(() => {
        if (!cancelled) setPostUseSources({ traces: [], visits: [] })
      })
    return () => {
      cancelled = true
    }
  }, [open, item?.id, item?.source])

  // 来源失败组（12-15 需求5）：API 巡检举措（source='api_patrol'）的关联反馈是
  // 失败组行（action_id 外键），按 actionId 反查——同源接口与列表 cell 一致
  // （patrolClient.listFailureGroupsByActionId），传 rows 给纯展示组件。
  const [patrolFailureGroups, setPatrolFailureGroups] = useState(
    /** @type {Array<Record<string, unknown>>} */ ([]),
  )
  useEffect(() => {
    let cancelled = false
    if (!open || item?.source !== 'api_patrol' || !item?.id) {
      setPatrolFailureGroups([])
      return undefined
    }
    listFailureGroupsByActionId(item.id)
      .then((res) => {
        if (cancelled) return
        setPatrolFailureGroups(res?.rows || [])
      })
      .catch(() => {
        if (!cancelled) setPatrolFailureGroups([])
      })
    return () => {
      cancelled = true
    }
  }, [open, item?.id, item?.source])
  // 用后即评聚合问题面（11-27 需求）：与分区4/5 共用同一份 postUseSources（同源判定纪律），
  // 签名 = 产品×来源两类（11-27 拍板），月份进趋势轴不进签名（面碎成单月则压降失效）。
  const postUseScope = useMemo(
    () => (item?.source === 'post_use'
      ? buildPostUseActionProblemScope(item, postUseSources)
      : null),
    [item, postUseSources],
  )
  const fieldsDisabled = !canEdit || locked
  const coreDisabled = !canEdit || coreFieldsLocked
  const journey = item ? resolveJourneyDisplay(item, feedbackByTicketId) : null
  const sources = item?.linkedDataSources || []
  const linkedTicketCount = new Set(linkedTicketIds.map((id) => String(id).trim()).filter(Boolean)).size
  const problemScope = useMemo(
    () => (item ? buildActionProblemScope(item, feedbackByTicketId, productNameByKey) : null),
    [item, feedbackByTicketId, productNameByKey],
  )

  // 举一反三升级（v3.1/v3.3）：已升级态反查 + 升级 Modal
  const navigate = useNavigate()
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const {
    list: actionGenerizations,
    reload: reloadActionGenerizations,
  } = useActionGeneralizations(item?.id || '')
  const hasInProgressGeneralization = actionGenerizations.some((g) => g.status === 'in_progress')

  return (
    <Drawer
      title={
        <ActionItemDrawerTitle
          item={item}
          productNameByKey={productNameByKey}
          requirementLinked={requirementLinked}
        />
      }
      size={ACTION_ITEM_DRAWER_WIDTH}
      open={open}
      onClose={onClose}
      closable={{ placement: 'end' }}
      destroyOnClose
      styles={{
        section: { overflow: 'hidden' },
        body: { overflowX: 'hidden', overflowY: 'auto' },
      }}
      footer={
        canEdit && !locked ? (
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>取消</Button>
            <Button type="primary" loading={saving} onClick={onSave}>
              保存
            </Button>
          </div>
        ) : (
          <div className="flex justify-end">
            <Button onClick={onClose}>关闭</Button>
          </div>
        )
      }
    >
      {item ? (
        <div className="min-w-0 max-w-full drawer-space-y overflow-x-hidden">
          {/* ── 分区 1：举措内容 ── */}
          <div className="drawer-section-gap">
            <div className="section-title">举措</div>
            <div className="page-card-sm">
              {/* 状态型信息由状态位承载（标题状态Tag + 表单只读 + footer 关闭），不再用 Alert；
                  关联模式的说明由子模块说明行 + 「自动同步」徽章承载 */}
              {stale === 'other' ? (
                <Alert
                  type="warning"
                  showIcon
                  message="此举措已被他人更新"
                  description={
                    <>
                      {formatActionItemUpdatedByLine(item) || '列表数据已同步为较新版本。'}{' '}
                      继续编辑可能覆盖他人修改；保存时将再次校验。
                    </>
                  }
                  action={
                    <Button size="small" onClick={onReloadStale}>
                      加载最新
                    </Button>
                  }
                />
              ) : null}
              {stale === 'own_task' ? (
                <Alert
                  type="info"
                  showIcon
                  message="此举措已被你发起的批量任务更新"
                  description="列表数据已同步为较新版本，如需基于最新内容继续编辑请加载。"
                  action={
                    <Button size="small" onClick={onReloadStale}>
                      加载最新
                    </Button>
                  }
                />
              ) : null}

              <Form form={form} layout="vertical">
                <Form.Item
                  name="content"
                  label="举措内容"
                  rules={[
                    { required: true, message: '请输入举措内容' },
                    {
                      max: ACTION_ITEM_CONTENT_MAX_LENGTH,
                      message: `不超过 ${ACTION_ITEM_CONTENT_MAX_LENGTH} 字`,
                    },
                  ]}
                >
                  <Input.TextArea
                    rows={4}
                    showCount
                    maxLength={ACTION_ITEM_CONTENT_MAX_LENGTH}
                    disabled={coreDisabled}
                  />
                </Form.Item>
                <Form.Item
                  name="detail"
                  label="举措详情（可选）"
                  rules={[
                    {
                      max: ACTION_ITEM_DETAIL_MAX_LENGTH,
                      message: `不超过 ${ACTION_ITEM_DETAIL_MAX_LENGTH} 字`,
                    },
                  ]}
                >
                  <Input.TextArea
                    rows={5}
                    showCount
                    maxLength={ACTION_ITEM_DETAIL_MAX_LENGTH}
                    disabled={fieldsDisabled}
                  />
                </Form.Item>
                {!requirementLinked ? (
                  <>
                    <Form.Item name="status" label="状态" rules={[{ required: true }]}>
                      <Select
                        options={statusOptions}
                        disabled={coreDisabled}
                        onChange={onStatusChange}
                      />
                    </Form.Item>
                    <Form.Item
                      name="scheduleAt"
                      label="排期时间"
                      dependencies={['status']}
                      rules={
                        scheduleRequired
                          ? [{ required: true, message: '进行中须填写排期时间' }]
                          : []
                      }
                    >
                      <DatePicker
                        className="w-full"
                        format="YYYY-MM-DD"
                        placeholder={
                          scheduleDisabled && !locked
                            ? '当前状态无需排期'
                            : scheduleRequired
                              ? '请选择排期（必填）'
                              : undefined
                        }
                        allowClear
                        disabled={scheduleDisabled || !canEdit}
                      />
                    </Form.Item>
                  </>
                ) : null}
                <ActionItemRequirementLinkFields
                  form={form}
                  disabled={fieldsDisabled}
                  initialTicketDetails={item.requirementTickets}
                  onLinkModeChange={onRequirementLinkModeChange}
                />
              </Form>
            </div>
          </div>

          {/* ── 分区 2：洞察（瘦身后仅立项依据；恢复验证移入分区五效果验证） ── */}
          {(item.insightTheme || item.linkedInsightIds?.length || item.evidenceRecordIds?.length || item.triggerMetric) ? (
            <div className="drawer-section-gap">
              <div className="section-title">洞察</div>
              <div className="page-card-sm">
                <div className="space-y-3">
                  <Space size={[6, 6]} wrap>
                    {item.insightTheme ? <Tag color="blue" className="!m-0">{item.insightTheme}</Tag> : null}
                    <Tag className="!m-0">洞察 {item.linkedInsightIds?.length || 0}</Tag>
                    <Tag className="!m-0">证据 {item.evidenceRecordIds?.length || 0}</Tag>
                  </Space>
                  {item.triggerMetric ? (
                    <Typography.Text type="secondary" className="block text-xs">
                      触发指标：{item.triggerMetric.metric || '体验指标'} · {item.triggerMetric.period || '—'} · {item.triggerMetric.value ?? '—'}{item.triggerMetric.unit || ''}
                      {item.triggerMetric.baseline != null ? ` · 目标 ${item.triggerMetric.baseline}${item.triggerMetric.unit || ''}` : ''}
                    </Typography.Text>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {/* ── 分区 3：关联问题 ── */}
          <div className="drawer-section-gap">
            <div className="section-title">
              关联问题{problemScope && problemScope.problems.length > 1 ? `（共 ${problemScope.problems.length} 类）` : ''}
            </div>
            <div className="page-card-sm">
              <div className="space-y-3">
                {item.source === 'post_use' && postUseScope?.problems.length ? (
                  /* 用后即评聚合问题面（11-27 需求，两类来源拍板）：产品×溯源/回访聚合，face 卡片与工单侧同构 */
                  <PostUseProblemFaces problems={postUseScope.problems} />
                ) : problemScope && problemScope.problems.some((p) => p.ticketCount > 0) ? (
                  <Space direction="vertical" size={6} className="w-full">
                    {problemScope.problems
                      .filter((p) => p.ticketCount > 0)
                      .map((p) => (
                        <div key={p.key} className="sub-section-box">
                          <Space size={6} wrap>
                            <Typography.Text strong className="!text-sm">{p.productName}</Typography.Text>
                            <Typography.Text type="secondary" className="!text-xs">
                              {p.journeyL1}
                              {p.journeyL2 && p.journeyL2 !== p.journeyL1 ? ` / ${p.journeyL2}` : ''}
                            </Typography.Text>
                            <Tag className="!m-0 !text-xs">{p.ticketCount} 单</Tag>
                            {p.problemTypeLabel ? <Tag className="!m-0 !text-xs">{p.problemTypeLabel}</Tag> : null}
                            {p.requestSceneLabel ? <Tag className="!m-0 !text-xs">{p.requestSceneLabel}</Tag> : null}
                          </Space>
                          {p.painPointSample ? (
                            <Typography.Paragraph type="secondary" className="!mb-0 !mt-1 !text-[13px]" ellipsis={{ rows: 2, tooltip: p.painPointSample }}>
                              {p.painPointSample}
                            </Typography.Paragraph>
                          ) : null}
                        </div>
                      ))}
                  </Space>
                ) : (
                  <Space size={[6, 6]} wrap>
                    <Tag className="!m-0">{item.problemTypeSnapshot?.trim() || '问题类型：—'}</Tag>
                    <Tag className="!m-0">
                      {journey?.journeyL1 || '用户旅程：—'}
                      {journey?.journeyL2 ? ` / ${journey.journeyL2}` : ''}
                    </Tag>
                    {sources.map((source) => (
                      <Tag key={source} className="!m-0">
                        {DATA_SOURCE_LABELS[source] || source}
                      </Tag>
                    ))}
                    {!sources.length ? <Tag className="!m-0">来源：—</Tag> : null}
                  </Space>
                )}
                {item.painPointSnapshot?.trim() ? (
                  <div className="sub-section-box">
                    <div className="sub-section-label">
                      <span>问题（举措快照）</span>
                    </div>
                    <Typography.Paragraph
                      className="!mb-0 text-sm text-ink-800"
                      ellipsis={{ rows: 3, tooltip: item.painPointSnapshot?.trim() || '—' }}
                    >
                      {item.painPointSnapshot?.trim() || '—'}
                    </Typography.Paragraph>
                  </div>
                ) : null}
                <Typography.Text type="secondary" className="block text-xs">
                  首次提出 {item.firstProposedAt || '—'} · 最近更新{' '}
                  {formatActionItemUpdatedByDisplay(item)} · {formatActionItemUpdatedAtDisplay(item)}
                </Typography.Text>
              </div>
            </div>
          </div>

          {/* ── 分区 4：关联反馈 ── */}
          <div className="drawer-section-gap">
            <div className="section-title">
              {/* 数量同源（11-27）：工单数 + 溯源/回访数并列展示——列表「关联反馈」单元格（LinkedTicketsCell）=
                  工单 + traces + visits，抽屉标题并列报数不造矛盾 */}
              {/* 12-15 需求5：巡检举措关联反馈 = 失败组（E6 hint 同口径），标题如实报组数 */}
              {/* 12-21 跨档关联同步：各非巡检档的溯源/回访关联都计入标题（不再限用后即评档） */}
              {item.source === 'api_patrol'
                ? `关联反馈（来源失败组 ${patrolFailureGroups.length}）`
                : postUseLinkedCount
                  ? `关联反馈（溯源/回访 ${postUseLinkedCount}${linkedTicketCount ? ` · 工单 ${linkedTicketCount}` : ''}）`
                  : `关联反馈（${linkedTicketCount}）`}
            </div>
            {linkedTicketCount ? (
              <div className="page-card-sm">
                <LinkedTicketsInlineList
                  ticketIds={linkedTicketIds}
                  feedbackByTicketId={feedbackByTicketId}
                  onOpenTicket={onOpenTicket}
                />
              </div>
            ) : null}

            {/* 关联溯源/回访（11-27 需求）：每条展示客户反馈 + 回溯结果（溯源）/
                回访结果与内部评估（回访）；数据由本抽屉单次 fetch 传入（同源判定纪律）。
                12-21 跨档关联同步：工单/留观档有回访/溯源关联时也显示（用后即评档保留空态）。 */}
            {item.source === 'api_patrol' ? null : item.source === 'post_use' || postUseLinkedCount ? (
              <div className={linkedTicketCount ? 'mt-2' : ''}>
                <div className="page-card-sm">
                  <PostUseLinkedSourceList
                    traces={postUseSources.traces}
                    visits={postUseSources.visits}
                  />
                </div>
              </div>
            ) : null}

            {/* 来源失败组（12-15 需求5）：API 巡检举措的关联反馈分区——
                firstRequestId 可复制 + 日期/资源池/接口/根因/状态 Tag + 点击跳转
                失败页（groupId 参数由 E5 消费开组抽屉）。 */}
            {item.source === 'api_patrol' ? (
              <div className="page-card-sm">
                <PatrolLinkedFailureGroups
                  groups={patrolFailureGroups}
                  onOpenGroup={(groupId) =>
                    navigate(`/api-patrol/failures?groupId=${encodeURIComponent(String(groupId))}`)
                  }
                />
              </div>
            ) : null}

            {/* 举一反三（v3.1/v3.3 升级通路）：升级入口 / 已升级列表 */}
            <div className="mt-2">
              <div className="section-title">举一反三</div>
              <div className="page-card-sm space-y-2">
                {actionGenerizations.length ? (
                  <div className="space-y-1.5">
                    {actionGenerizations.map((g) => (
                      <div
                        key={g.id}
                        className="flex items-center justify-between gap-2 rounded-md border border-ink-100 p-2"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button
                              size="small"
                              type="link"
                              className="!h-auto !px-0 !py-0 text-[13px]"
                              onClick={() =>
                                onOpenGeneralization
                                  ? onOpenGeneralization(g.id)
                                  : navigate(
                                      `/actions?tab=generalization&issueId=${encodeURIComponent(g.id)}`,
                                    )
                              }
                            >
                              {g.title}
                            </Button>
                            {g.status === 'in_progress' ? <Tag color="processing" className="!m-0">进行中</Tag> : null}
                            {g.status === 'completed' ? <Tag color="success" className="!m-0">已完成</Tag> : null}
                            {g.status === 'terminated' ? <Tag className="!m-0">未完成终止</Tag> : null}
                          </div>
                          <Typography.Text type="secondary" className="text-xs">
                            {g.category ? `${g.category} · ` : ''}出现 {g.occurrenceCount ?? 0} 次
                            {g.originActionId === item?.id ? ' · 由本举措升级创建' : ' · 本举措升级关联'}
                          </Typography.Text>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : canEdit ? (
                  <Typography.Text type="secondary" className="block text-xs">
                    暂无。该举措的问题若具备共性，可升级为举一反三问题做系统性排查。
                  </Typography.Text>
                ) : (
                  <Typography.Text type="secondary" className="block text-xs">暂无</Typography.Text>
                )}
                {canEdit && !hasInProgressGeneralization ? (
                  <Button size="small" onClick={() => setUpgradeOpen(true)}>
                    升级为举一反三
                  </Button>
                ) : null}
                {hasInProgressGeneralization ? (
                  <Typography.Text type="secondary" className="block text-xs">
                    已有进行中的举一反三问题，完成后可再次升级开启新一轮。
                  </Typography.Text>
                ) : null}
              </div>
            </div>

            {observationIssueId ? (
              <div className="mt-2">
                <div className="section-title">
                  留观证据（{observationLinks.length}）
                  {observationIssue?.title ? (
                    <span className="ml-2 text-xs font-normal text-ink-500">
                      {observationIssue.title}
                    </span>
                  ) : null}
                </div>
                <div className="page-card-sm space-y-2">
                  {observationIssue?.summary ? (
                    <div className="sub-section-box">
                      <div className="sub-section-label">
                        <span>问题描述</span>
                      </div>
                      <Typography.Paragraph
                        className="!mb-0 text-sm text-ink-800"
                        ellipsis={{ rows: 3, tooltip: observationIssue.summary }}
                      >
                        {observationIssue.summary}
                      </Typography.Paragraph>
                    </div>
                  ) : null}
                  {(() => {
                    const ticketEv = observationLinks.filter(
                      (l) => l.linkStatus === 'confirmed' && l.recordDataSource !== 'post_use_rating',
                    )
                    const ratingEv = observationLinks.filter(
                      (l) => l.linkStatus === 'confirmed' && l.recordDataSource === 'post_use_rating',
                    )
                    return (
                      <>
                        <div>
                          <Typography.Text type="secondary" className="mb-1 block text-xs">
                            工单证据（{ticketEv.length}）
                          </Typography.Text>
                          <div className="space-y-1">
                            {ticketEv.length ? ticketEv.map((l) => (
                              <div
                                key={l.id}
                                className="flex items-center gap-2 rounded-md border border-ink-100 px-2 py-1"
                              >
                                {l.ticketId && onOpenTicket ? (
                                  <Button
                                    size="small"
                                    type="link"
                                    className="!px-0"
                                    onClick={() => onOpenTicket(l.ticketId)}
                                  >
                                    {l.ticketId}
                                  </Button>
                                ) : (
                                  l.ticketId ? (
                                    <Typography.Text className="text-xs">{l.ticketId}</Typography.Text>
                                  ) : null
                                )}
                                <Typography.Text type="secondary" className="text-xs">
                                  {DATA_SOURCE_LABELS[l.recordDataSource] || l.recordDataSource}
                                </Typography.Text>
                              </div>
                            )) : (
                              <Typography.Text type="secondary" className="text-xs">—</Typography.Text>
                            )}
                          </div>
                        </div>
                        <div>
                          <Typography.Text type="secondary" className="mb-1 block text-xs">
                            评价证据（{ratingEv.length}）
                          </Typography.Text>
                          <div className="space-y-1">
                            {ratingEv.length ? ratingEv.map((l) => (
                              <div
                                key={l.id}
                                className="rounded-md border border-ink-100 px-2 py-1"
                              >
                                <div className="flex items-center gap-2">
                                  <Tag color="blue" className="!m-0">用后即评</Tag>
                                  <Typography.Text type="secondary" className="text-xs">
                                    {formatLocalDate(l.lastSeenAt) || formatLocalDate(l.linkedAt) || ''}
                                  </Typography.Text>
                                </div>
                                {l.matchedExcerpt ? (
                                  <Typography.Text className="mt-0.5 block text-xs" ellipsis={{ tooltip: l.matchedExcerpt }}>
                                    {l.matchedExcerpt}
                                  </Typography.Text>
                                ) : null}
                              </div>
                            )) : (
                              <Typography.Text type="secondary" className="text-xs">—</Typography.Text>
                            )}
                          </div>
                        </div>
                        <Typography.Text type="secondary" className="block text-xs">
                          证据来自留观问题「{observationIssue?.title || item?.painPointSnapshot?.trim() || item?.content}」升级时确认的关联记录。
                        </Typography.Text>
                      </>
                    )
                  })()}
                </div>
              </div>
            ) : null}
          </div>

          {/* ── 分区 5：效果验证（压降 + 恢复两口径合并，方案 A） ── */}
          <div className="drawer-section-gap">
            <div className="section-title">效果验证</div>
            <div className="page-card-sm">
              {(item.recoveryValidation?.label || item.recoveryValidation?.explanation) ? (
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Typography.Text type="secondary" className="text-xs">
                      用户评分：
                    </Typography.Text>
                    <Typography.Text className="text-[13px]">
                      {item.triggerMetric?.value ?? '—'}{item.triggerMetric?.unit || ''}
                      {item.triggerMetric?.baseline != null ? `（目标 ≥ ${item.triggerMetric.baseline}${item.triggerMetric.unit || ''}）` : ''}
                    </Typography.Text>
                    {item.recoveryValidation?.label ? (
                      <Tag
                        color={item.recoveryValidation.status === 'recovered' ? 'green' : item.recoveryValidation.status === 'not_recovered' ? 'red' : 'gold'}
                        className="!m-0"
                      >
                        {item.recoveryValidation.label}
                      </Tag>
                    ) : null}
                  </div>
                  {item.recoveryValidation?.explanation ? (
                    <div className="rounded bg-ink-50 px-2 py-1 text-xs text-secondary">
                      {item.recoveryValidation.explanation}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {/* 11-27 用后即评聚合面：预构建 scope 传入（与分区3/4 共用 postUseSources），
                  两类来源签名（拍板）、linked-only 趋势、评估状态 Tag 展示；记录非"单"、无负向线 */}
              {item.source === 'post_use' ? (
                <ActionProblemScopePanel
                  scope={postUseScope}
                  unitLabel="条"
                  areaName="反馈条数"
                  emptyText="暂无关联溯源/回访，无法做效果验证"
                  showNegative={false}
                />
              ) : (
                <ActionProblemScopePanel
                  action={item}
                  feedbackByTicketId={feedbackByTicketId}
                  productNameByKey={productNameByKey}
                />
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* 升级为举一反三 Modal（v3.1/v3.3）：双模式新建/关联已有 + 证据全量继承 */}
      {open && item ? (
        <GeneralizationUpgradeModal
          open={upgradeOpen}
          onClose={() => setUpgradeOpen(false)}
          item={item}
          onUpgraded={() => void reloadActionGenerizations()}
        />
      ) : null}
    </Drawer>
  )
}
