import { Button, Typography } from 'antd'

/**
 * V2 ④章「建议怎么办」——行动建议，全部规则层可复算，零 LLM 依赖。
 *
 * 三类建议：先跟进已有举措（对账）/ 按假说验证（佐证记录入口）/ 样本不足如实说。
 * 布局对齐第一版建议横排先例（type 徽标 + 标题 + 为什么 + 依据入口）。
 */
const REC_TYPE_LABELS = {
  follow_up: '跟进',
  investigate: '验证',
  collect: '补证据',
  expectation_gap: '预期',
}

function RecRow({ item, index, onTicketClick }) {
  return (
    <div className="grid gap-x-6 gap-y-2 border-b border-ink-50 pb-3 last:border-0 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_auto] sm:items-center">
      <div>
        <span className="mr-2 text-xs text-ink-400">{index + 1}</span>
        <span className="rounded-md bg-ink-50 px-1.5 py-0.5 text-xs text-ink-600">{REC_TYPE_LABELS[item.type] || item.type}</span>
        <div className="mt-1 text-sm font-medium text-ink-900">{item.title}</div>
      </div>
      <div className="text-xs leading-relaxed text-ink-500">
        <span className="text-ink-400">为什么：</span>{item.why}
        <div className="text-ink-700">{item.text}</div>
      </div>
      <div className="sm:text-right">
        {item.sourceIds?.length ? (
          <Button
            type="link"
            size="small"
            className="!h-auto !px-0 text-xs"
            onClick={() => onTicketClick?.(item.sourceIds[0])}
          >
            依据 {item.sourceIds.length} 条
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/**
 * @param {{
 *   recommendations: {
 *     items: Array<{ id: string, type: string, title: string, why: string, text: string, sourceIds: string[] }>,
 *     llmApplied: boolean,
 *   },
 *   onTicketClick?: (id: string) => void,
 * }} props
 */
export default function RecommendationsCard({ recommendations, onTicketClick }) {
  const items = recommendations?.items || []
  return (
    <section id="recommendations" className="page-card scroll-mt-20 space-y-3">
      <div className="page-card-header">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="page-card-title">④ 建议怎么办</span>
          <Typography.Text type="secondary" className="text-xs">规则层对账，未接入 LLM 判断</Typography.Text>
        </div>
      </div>
      <div className="space-y-3">
        {items.map((item, index) => (
          <RecRow key={item.id} item={item} index={index} onTicketClick={onTicketClick} />
        ))}
      </div>
    </section>
  )
}
