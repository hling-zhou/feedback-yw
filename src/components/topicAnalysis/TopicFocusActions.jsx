import { Button, Input, Popconfirm, Select, Tag, Typography } from 'antd'
import { PlusOutlined } from '@ant-design/icons'

/**
 * P1-④ 行动收口「本专题关注」（12-04 拍板，对齐 V2 月报「本月/本季关注」机制）：
 * L1 决策层区块，merge 两路呈现——
 * ① 系统建议（analysis.recommendations，带假说溯源，只读）；
 * ② 人工指派（report.actionAssignments，独立字段 supplements 同款——重算不覆盖，
 *   编辑入口内联 Popover/表单，保存走 saveTopicReport）。
 * 不写回 action_items 库：专题报告是专项优化的输入，与举措库只单向消费（计数展示）。
 *
 * 行动标签枚举复用 V2 四类（defect_fix/callback_followup/appeal_closure/observe）。
 */

export const TOPIC_ACTION_TYPE_LABELS = {
  defect_fix: '缺陷修复',
  callback_followup: '回访跟进',
  appeal_closure: '诉求闭环',
  observe: '持续观察',
}

export const TOPIC_ACTION_TYPE_OPTIONS = Object.entries(TOPIC_ACTION_TYPE_LABELS).map(([value, label]) => ({ value, label }))

/**
 * @typedef {Object} TopicActionAssignment 关注项（存 report.actionAssignments）
 * @property {string} id
 * @property {string} title
 * @property {'defect_fix' | 'callback_followup' | 'appeal_closure' | 'observe'} actionType
 * @property {string} owner
 * @property {string} team
 * @property {string} acceptance
 * @property {string} createdAt
 */

/**
 * @param {{
 *   recommendations?: any[],
 *   assignments?: TopicActionAssignment[],
 *   inventoryOpenCount?: number,
 *   canEdit?: boolean,
 *   onAddAssignment?: (item: TopicActionAssignment) => void,
 *   onUpdateAssignment?: (id: string, patch: Partial<TopicActionAssignment>) => void,
 *   onRemoveAssignment?: (id: string) => void,
 * }} props
 */
export default function TopicFocusActions({
  recommendations = [],
  assignments = [],
  inventoryOpenCount = 0,
  canEdit = false,
  onAddAssignment,
  onUpdateAssignment,
  onRemoveAssignment,
}) {
  const addAssignment = () => {
    onAddAssignment?.({
      id: `asg-${Date.now()}`,
      title: '',
      actionType: 'defect_fix',
      owner: '',
      team: '',
      acceptance: '',
      createdAt: new Date().toISOString(),
    })
  }

  return (
    <div className="rounded-lg border border-ink-100 bg-ink-50/60 p-3" data-testid="topic-focus-actions">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-ink-900">本专题关注</span>
        <span className="text-xs text-ink-400">为专项优化派活：谁、做什么、验收什么</span>
        {inventoryOpenCount ? (
          <Tag className="!m-0" color="blue">关联开放举措 {inventoryOpenCount} 项</Tag>
        ) : null}
        {canEdit ? (
          <Button type="link" size="small" className="!h-auto !px-0 ml-auto" icon={<PlusOutlined />} onClick={addAssignment}>
            添加关注项
          </Button>
        ) : null}
      </div>

      {assignments.length ? (
        <div className="space-y-2">
          {assignments.map((item) => (
            <div key={item.id} className="rounded-md border border-ink-100 bg-white p-2.5">
              {canEdit ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      size="small"
                      value={item.actionType}
                      options={TOPIC_ACTION_TYPE_OPTIONS}
                      className="w-28"
                      onChange={(value) => onUpdateAssignment?.(item.id, { actionType: value })}
                    />
                    <Input
                      size="small"
                      placeholder="关注项标题（如：退订后配额未释放需主动清欠）"
                      value={item.title}
                      className="flex-1"
                      min={0}
                      onChange={(event) => onUpdateAssignment?.(item.id, { title: event.target.value })}
                    />
                    <Popconfirm title="删除该关注项？" okText="删除" cancelText="取消" onConfirm={() => onRemoveAssignment?.(item.id)}>
                      <Button size="small" danger type="text">删除</Button>
                    </Popconfirm>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <Input size="small" placeholder="责任人" value={item.owner} onChange={(event) => onUpdateAssignment?.(item.id, { owner: event.target.value })} />
                    <Input size="small" placeholder="班组" value={item.team} onChange={(event) => onUpdateAssignment?.(item.id, { team: event.target.value })} />
                    <Input size="small" placeholder="验收标准（如：连续 2 个月新增为 0）" value={item.acceptance} onChange={(event) => onUpdateAssignment?.(item.id, { acceptance: event.target.value })} />
                  </div>
                </div>
              ) : (
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Tag className="!m-0" color="default">{TOPIC_ACTION_TYPE_LABELS[item.actionType] || item.actionType}</Tag>
                    <span className="text-sm font-medium text-ink-900">{item.title || '（未填写标题）'}</span>
                  </div>
                  <div className="mt-1 text-xs text-ink-500">
                    {[
                      item.owner ? `责任人：${item.owner}` : '',
                      item.team ? `班组：${item.team}` : '',
                      item.acceptance ? `验收：${item.acceptance}` : '',
                    ].filter(Boolean).join(' · ') || '未填写责任人/验收标准'}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <Typography.Text type="secondary" className="text-xs">
          尚未指派关注项{canEdit ? '——点击「添加关注项」为专项优化派活' : '（编辑权限可添加）'}
        </Typography.Text>
      )}

      {recommendations.length ? (
        <div className="mt-2 border-t border-ink-100 pt-2">
          <Typography.Text type="secondary" className="text-xs">系统建议（只读，供指派参考）</Typography.Text>
          <div className="mt-1 space-y-1">
            {recommendations.slice(0, 4).map((item) => (
              <div key={item.id} className="text-xs text-ink-600">
                <span className="rounded bg-ink-50 px-1 py-0.5 text-ink-500">{item.title}</span>
                <span className="ml-1.5">{item.text}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
