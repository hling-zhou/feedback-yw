import { useMemo } from 'react'
import { Button, Tag, Tooltip, Typography, message } from 'antd'

/** 有效根因口径（与失败组列表展示同源）：manual 优先 COALESCE */
/** @param {Record<string, unknown> | null | undefined} group */
function displayRootCause(group) {
  const l1 = String(group?.rootCauseL1Manual || '').trim() || String(group?.rootCauseL1 || '').trim()
  const l2 = String(group?.rootCauseL2Manual || '').trim() || String(group?.rootCauseL2 || '').trim()
  if (l1 && l2 && l1 !== l2) return `${l1} · ${l2}`
  return l1 || l2 || ''
}

/**
 * 举措详情抽屉内的「来源失败组」纯展示列表（12-15 需求5）。
 * API 巡检举措（source='api_patrol'）的关联反馈是失败组（api_patrol_failure_groups
 * 行，action_id 外键），与投诉/咨询工单的 linkedTicketIds 是两条数据链——
 * 数据由宿主 ActionItemDrawer 单次 fetch（/api/patrol/failures/groups/by-action/:actionId，
 * patrolClient.listFailureGroupsByActionId）后传入，同源判定纪律。
 *
 * 每条展示：日期 · 资源池 · 接口 · 客户 · 根因 · 状态 Tag + firstRequestId 可复制；
 * 点击条目跳转巡检失败页并打开对应组抽屉（onOpenGroup 回调，E5 消费 groupId 参数）。
 * 为空时如实显示 —，空列表显示「暂无关联失败组」。
 *
 * @param {Object} props
 * @param {Array<Record<string, unknown>>} [props.groups]
 * @param {(groupId: number | string) => void} [props.onOpenGroup] - 点击条目回调（跳失败页开组抽屉）
 */
export default function PatrolLinkedFailureGroups({ groups = [], onOpenGroup }) {
  const [messageApi, contextHolder] = message.useMessage()

  const rows = useMemo(
    () => groups.map((group) => ({
      key: String(group.id ?? ''),
      // id 供 onOpenGroup(groupId) 消费（宿主 navigate 带 groupId 查询参数）：string | number 收紧
      id: typeof group.id === 'number' ? group.id : String(group.id ?? ''),
      date: String(group.groupDate || '').trim(),
      pool: String(group.poolName || '').trim(),
      apiPath: String(group.apiPath || '').trim(),
      userName: String(group.userName || '').trim(),
      productName: String(group.productName || group.productKey || '').trim(),
      firstRequestId: String(group.firstRequestId || '').trim(),
      rootCause: displayRootCause(group),
      status: String(group.productActionStatus || '').trim(),
    })),
    [groups],
  )

  if (!groups.length) {
    return <Typography.Text type="secondary">暂无关联失败组</Typography.Text>
  }

  const copyRequestId = async (requestId) => {
    try {
      await navigator.clipboard.writeText(requestId)
      messageApi.success('RequestID 已复制')
    } catch {
      messageApi.warning('复制失败，请手动选中复制')
    }
  }

  return (
    <div className="space-y-2">
      {contextHolder}
      <Typography.Text type="secondary" className="block text-xs">
        共 {groups.length} 个失败组指本举措
      </Typography.Text>
      <div className="space-y-2">
        {rows.map((row) => (
          <div
            key={row.key}
            className="rounded-md border border-ink-100 p-2"
            role={onOpenGroup ? 'button' : undefined}
            tabIndex={onOpenGroup ? 0 : undefined}
            onClick={onOpenGroup ? () => onOpenGroup(row.id) : undefined}
            onKeyDown={
              onOpenGroup
                ? (event) => {
                    if (event.key === 'Enter') onOpenGroup(row.id)
                  }
                : undefined
            }
            style={onOpenGroup ? { cursor: 'pointer' } : undefined}
          >
            <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {row.status ? (
                  <Tag
                    color={row.status === '已处理' ? 'success' : row.status === 'pending_diagnosis' ? 'default' : 'processing'}
                    className="!m-0 !text-[10px]"
                  >
                    {row.status === 'pending_diagnosis' ? '未诊断' : row.status}
                  </Tag>
                ) : null}
                <Typography.Text className="text-xs font-medium text-ink-800">
                  {row.date || '—'}
                </Typography.Text>
                {row.pool ? (
                  <Typography.Text type="secondary" className="text-[11px]">
                    {row.pool}
                  </Typography.Text>
                ) : null}
              </div>
              {onOpenGroup ? (
                <Button
                  size="small"
                  type="link"
                  className="!h-auto !px-0 !py-0 text-[11px]"
                  onClick={(event) => {
                    event.stopPropagation()
                    onOpenGroup(row.id)
                  }}
                >
                  查看失败组
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
              {row.apiPath ? (
                <Typography.Text className="break-all font-mono text-ink-700">
                  {row.apiPath}
                </Typography.Text>
              ) : null}
              {row.userName ? (
                <Typography.Text type="secondary">客户 {row.userName}</Typography.Text>
              ) : null}
              {row.productName ? (
                <Typography.Text type="secondary">{row.productName}</Typography.Text>
              ) : null}
            </div>
            {row.rootCause ? (
              <Typography.Text type="secondary" className="mt-1 block text-[11px]">
                根因：
                <Typography.Text className="text-ink-700">{row.rootCause}</Typography.Text>
              </Typography.Text>
            ) : null}
            {row.firstRequestId ? (
              <div className="mt-1 flex items-center gap-1">
                <Tooltip title="点击复制 RequestID，可在失败请求列表搜索">
                  <Typography.Text
                    className="cursor-pointer break-all font-mono text-[11px] text-blue-600"
                    onClick={(event) => {
                      event.stopPropagation()
                      void copyRequestId(row.firstRequestId)
                    }}
                  >
                    {row.firstRequestId}
                  </Typography.Text>
                </Tooltip>
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  )
}
