import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Button, Popover, Space, Typography, message } from 'antd'
import { CopyOutlined } from '@ant-design/icons'
import { buildFeedbacksUrl } from '../../lib/feedbackFilters.js'
import { copyTextToClipboard } from '../../lib/clipboard.js'
import {
  groupLinkedTicketIdsByMonth,
  UNKNOWN_LINKED_FEEDBACK_MONTH,
} from '../../lib/actionItemLinkedFeedback.js'

/**
 * @param {Object} props
 * @param {string[]} props.ticketIds
 * @param {Map<string, import('../../lib/types.js').FeedbackRecord>} [props.feedbackByTicketId]
 * @param {string} [props.title]
 * @param {(ticketId: string) => void} [props.onOpenTicket]
 * @param {{ traces: any[], visits: any[] } | null} [props.postUseSources] - 回访/溯源关联（12-21 跨档关联
 *   同步：宿主批量查询结果；null = 未到 → 显示加载中；缺省 undefined = 宿主不提供，保持纯工单展示）
 */
export default function LinkedTicketsCell({
  ticketIds,
  feedbackByTicketId,
  title = '关联反馈',
  onOpenTicket,
  postUseSources,
}) {
  const ids = ticketIds || []
  const groups = useMemo(
    () => groupLinkedTicketIdsByMonth(ids, feedbackByTicketId),
    [ids, feedbackByTicketId],
  )
  const postUseItems = useMemo(
    () => [
      ...(postUseSources?.traces || []).map((item) => ({ ...item, linkType: '产品部溯源' })),
      ...(postUseSources?.visits || []).map((item) => ({ ...item, linkType: '省代表回访' })),
    ],
    [postUseSources],
  )

  // 12-21：宿主提供批量数据且未到 → 加载中（用户拍板：此列等接口返回再出数字，不先小后大）
  if (postUseSources === null) {
    return (
      <Typography.Text type="secondary" className="text-xs">
        加载中…
      </Typography.Text>
    )
  }
  if (!ids.length && !postUseItems.length) return <Typography.Text type="secondary">—</Typography.Text>

  const copyLines = async (lines, successMessage) => {
    const ok = await copyTextToClipboard(lines.join('\n'))
    if (ok) message.success(successMessage)
    else message.error('复制失败')
  }

  const copyAll = () => void copyLines(ids, '已复制工单号')
  const copyGroup = (groupTicketIds) =>
    void copyLines(groupTicketIds, '已复制该月工单号')

  const renderTicketId = (ticketId) => {
    if (onOpenTicket) {
      return (
        <Button
          type="link"
          size="small"
          className="!h-auto !px-0 !text-xs !text-ink-800 hover:!text-brand-600"
          onClick={(event) => {
            event.stopPropagation()
            onOpenTicket(ticketId)
          }}
        >
          {ticketId}
        </Button>
      )
    }
    return (
      <Typography.Text className="text-xs text-ink-800">
        {ticketId}
      </Typography.Text>
    )
  }

  const content = (
    <div className="min-w-[14rem] max-w-[22rem] max-h-56 overflow-y-auto">
      <Typography.Text type="secondary" className="mb-2 block text-xs">
        共 {ids.length} 条 · 按数据月份
      </Typography.Text>
      <Space direction="vertical" size={10} className="w-full">
        {groups.map((group) => (
          <div key={group.month}>
            <div className="mb-1 flex items-center justify-between gap-2">
              {group.month !== UNKNOWN_LINKED_FEEDBACK_MONTH ? (
                <Link
                  to={buildFeedbacksUrl({ month: group.month })}
                  className="text-xs font-medium text-brand-600 hover:text-brand-700"
                >
                  {group.label} · {group.ticketIds.length} 条
                </Link>
              ) : (
                <span className="text-xs font-medium text-ink-700">
                  {group.label} · {group.ticketIds.length} 条
                </span>
              )}
              <Button
                type="link"
                size="small"
                className="!h-auto !px-0 !text-[10px]"
                onClick={() => copyGroup(group.ticketIds)}
              >
                复制
              </Button>
            </div>
            <Space direction="vertical" size={2} className="w-full">
              {group.ticketIds.map((ticketId) => (
                <div key={ticketId}>{renderTicketId(ticketId)}</div>
              ))}
            </Space>
          </div>
        ))}
        {postUseItems.length > 0 && (
          <div className="border-t border-line-200 pt-2">
            <Typography.Text type="secondary" className="mb-1 block text-xs">
              回访/溯源 {postUseItems.length} 条
            </Typography.Text>
            <Space direction="vertical" size={6} className="w-full">
              {postUseItems.map((item) => (
                <div key={`${item.linkType}:${item.id}`} className="rounded border border-line-200 p-2">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <Typography.Text className="text-xs font-medium text-ink-800">
                      {item.linkType} · {item.customerName || item.groupName || '—'}
                    </Typography.Text>
                    <Typography.Text type="secondary" className="text-[10px]">
                      {item.importMonth || ''}
                    </Typography.Text>
                  </div>
                  <Typography.Text type="secondary" className="block text-[11px]">
                    产品：{item.product || item.productName || '—'}
                  </Typography.Text>
                </div>
              ))}
            </Space>
          </div>
        )}
        <Button type="link" size="small" icon={<CopyOutlined />} onClick={copyAll} className="!px-0">
          复制全部
        </Button>
      </Space>
    </div>
  )

  return (
    <Popover content={content} title={title} trigger="hover">
      <Button type="link" size="small" className="!px-0">
        {postUseItems.length > 0
          ? `${ids.length} 个工单 · 回访/溯源 ${postUseItems.length}`
          : `${ids.length} 个工单`}
      </Button>
    </Popover>
  )
}
