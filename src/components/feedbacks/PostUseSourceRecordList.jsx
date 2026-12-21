import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Collapse, Table, Tag, Typography } from 'antd'
import { resolvePostUseSourceRecords } from '../../lib/postUseSourceRecordClient.js'

/**
 * 抽屉内可展开的原始信息列表（2026-12-19 设计 §3.2 方案 2，批次 E3）。
 *
 * 在溯源 / 回访抽屉的「客户反馈」下方挂载，按来源分组展示这条存档记录聚合了哪些原始记录：
 *   【官网问卷类】  问卷名 / 填答时间 / 反馈原因 / 产品规格（每行标渠道）
 *   【投诉回访非10分】 回访工单编号 / 原工单编号 / 不满原因 / 产品规格
 *   【短信渠道】  问卷场景 / 客户回复时间 / 反馈原因 / 产品规格
 *
 * - 默认收起，展开时才请求接口（按需加载）。
 * - `sourceRecordIds` 为空（落地前的存量存档）时显示「该记录没有来源记录信息」，不请求接口。
 * - 某来源无记录则不出该组；反馈原因、产品规格为空的格留空（D8）。
 * - 分组与合并由服务端 buildSourceRecordGroups 完成，与回访邮件附件明细表共用同一逻辑。
 *
 * @param {object} props
 * @param {readonly string[] | undefined} props.sourceRecordIds 存档记录上的来源记录 id
 * @param {string} [props.className] 追加到最外层的类名
 * @param {(groups: import('../../lib/postUseRating/sourceRecordDetails.js').SourceRecordGroup[]) => void} [props.onGroupsLoaded]
 *   分组加载完成后的回调（抽屉用它取来源标签）
 * @param {boolean} [props.preload] 为 true 时不等用户展开，挂载即请求（抽屉需要在打开时就显示来源标签）
 */
export default function PostUseSourceRecordList({ sourceRecordIds, className = '', onGroupsLoaded, preload = false }) {
  const ids = useMemo(
    () => (Array.isArray(sourceRecordIds) ? sourceRecordIds.map((id) => String(id ?? '').trim()).filter(Boolean) : []),
    [sourceRecordIds],
  )
  const [open, setOpen] = useState(false)
  const [groups, setGroups] = useState(/** @type {import('../../lib/postUseRating/sourceRecordDetails.js').SourceRecordGroup[]} */ ([]))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const onGroupsLoadedRef = useRef(onGroupsLoaded)
  useEffect(() => { onGroupsLoadedRef.current = onGroupsLoaded }, [onGroupsLoaded])

  const load = useCallback(async () => {
    if (!ids.length) return
    setLoading(true)
    setError('')
    try {
      const data = await resolvePostUseSourceRecords(ids)
      const next = Array.isArray(data?.groups) ? data.groups : []
      setGroups(next)
      onGroupsLoadedRef.current?.(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [ids])

  // 展开（且有 id）时才请求；preload 时挂载即请求。已加载过则不重复请求。
  useEffect(() => {
    if ((open || preload) && ids.length && !groups.length && !loading && !error) load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preload, ids, groups.length, loading, error])

  // ids 变化（切换到另一条记录）时重置，避免显示上一条的分组
  const idsKey = ids.join('\u0000')
  useEffect(() => {
    setGroups([])
    setError('')
    setLoading(false)
    setOpen(false)
  }, [idsKey])

  if (!ids.length) {
    return (
      <Typography.Text type="secondary" className={`block text-xs ${className}`.trim()}>
        该记录没有来源记录信息
      </Typography.Text>
    )
  }

  const items = groups.map((group) => ({
    key: group.sourceType,
    label: (
      <span>
        {GROUP_LABELS[group.sourceType] || group.sourceType}
        <Typography.Text type="secondary" className="ml-2 text-xs">{group.records.length} 条</Typography.Text>
      </span>
    ),
    children: <GroupTable group={group} />,
  }))

  return (
    <div className={className}>
      <Collapse
        size="small"
        activeKey={open ? ['source'] : []}
        onChange={(keys) => setOpen(Array.isArray(keys) ? keys.includes('source') : keys === 'source')}
        items={[{
          key: 'source',
          label: (
            <span>
              来源记录
              <Typography.Text type="secondary" className="ml-2 text-xs">
                {loading ? '加载中…' : error ? '加载失败' : open ? `${groups.reduce((n, g) => n + g.records.length, 0)} 条` : `${ids.length} 条`}
              </Typography.Text>
            </span>
          ),
          children: error ? (
            <Typography.Text type="danger" className="text-xs">{error}</Typography.Text>
          ) : loading && !groups.length ? (
            <Typography.Text type="secondary" className="text-xs">加载中…</Typography.Text>
          ) : groups.length ? (
            <PostUseSourceRecordGroups groups={groups} />
          ) : (
            <Typography.Text type="secondary" className="text-xs">该记录没有来源记录信息</Typography.Text>
          ),
        }]}
      />
    </div>
  )
}

/**
 * 按来源分组展示明细（纯展示，无状态）。单独导出便于真渲染测试与复用。
 * @param {{ groups: import('../../lib/postUseRating/sourceRecordDetails.js').SourceRecordGroup[], defaultAllOpen?: boolean }} props
 *   defaultAllOpen：默认展开全部分组（否则各分组收起，由用户点开）
 */
export function PostUseSourceRecordGroups({ groups, defaultAllOpen = true }) {
  const list = groups || []
  const items = list.map((group) => ({
    key: group.sourceType,
    label: (
      <span>
        {GROUP_LABELS[group.sourceType] || group.sourceType}
        <Typography.Text type="secondary" className="ml-2 text-xs">{group.records.length} 条</Typography.Text>
      </span>
    ),
    children: <GroupTable group={group} />,
  }))
  return (
    <Collapse
      size="small"
      items={items}
      className="bg-transparent"
      defaultActiveKey={defaultAllOpen ? list.map((group) => group.sourceType) : []}
    />
  )
}

const GROUP_LABELS = /** @type {Record<string, string>} */ ({
  questionnaire: '官网问卷类',
  callback: '投诉回访非10分',
  sms: '短信渠道',
})

const CHANNEL_LABELS = /** @type {Record<string, string>} */ ({
  console: '官网评分类',
  option: '选项类',
  callback: '投诉回访',
  sms: '短信',
})

/** @param {string} value */
function cell(value) {
  const text = String(value ?? '').trim()
  return text ? <span className="whitespace-pre-wrap break-words">{text}</span> : ''
}

/** @param {string[]} values */
function reasonCell(values) {
  const list = (values || []).map((v) => String(v ?? '').trim()).filter(Boolean)
  return list.length ? <span className="whitespace-pre-wrap break-words">{list.join('；')}</span> : ''
}

/**
 * @param {{ group: import('../../lib/postUseRating/sourceRecordDetails.js').SourceRecordGroup }} props
 */
function GroupTable({ group }) {
  const rows = group.records.map((record, index) => ({ ...record, _key: `${group.sourceType}-${index}-${record.id}` }))
  const columns = COLUMNS_BY_GROUP[group.sourceType] || []
  return (
    <Table
      size="small"
      pagination={false}
      dataSource={rows}
      rowKey="_key"
      columns={columns}
      locale={{ emptyText: '' }}
    />
  )
}

const REASON_COLUMN = { title: '反馈原因', dataIndex: 'feedbackReasons', render: reasonCell }
const SPEC_COLUMN = { title: '产品规格', dataIndex: 'sourceProductName', render: cell }

/** 各来源的列定义；官网组每行标渠道（D7） */
const COLUMNS_BY_GROUP = /** @type {any} */ ({
  questionnaire: [
    {
      title: '渠道',
      dataIndex: 'channel',
      width: 96,
      render: (channel) => (CHANNEL_LABELS[channel] ? <Tag className="!m-0">{CHANNEL_LABELS[channel]}</Tag> : ''),
    },
    { title: '问卷名', dataIndex: 'surveyName', render: cell },
    { title: '填答时间', dataIndex: 'createdAt', width: 170, render: cell },
    REASON_COLUMN,
    SPEC_COLUMN,
  ],
  callback: [
    { title: '回访工单编号', dataIndex: 'followUpTicketId', render: cell },
    { title: '原工单编号', dataIndex: 'originalTicketId', render: cell },
    { title: '不满原因', dataIndex: 'lowScoreReason', render: cell },
    SPEC_COLUMN,
  ],
  sms: [
    { title: '问卷场景', dataIndex: 'scene', width: 120, render: cell },
    { title: '客户回复时间', dataIndex: 'createdAt', width: 170, render: cell },
    REASON_COLUMN,
    SPEC_COLUMN,
  ],
})

export { GROUP_LABELS, CHANNEL_LABELS }
