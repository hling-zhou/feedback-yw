import { Button, Typography } from 'antd'

/**
 * V2 ④章「建议怎么办」——规则层建议为主 + LLM 开放建议（12-07 拍板）。
 *
 * 规则层三类：先跟进已有举措（对账）/ 按优先级验证假说（聚合一行，不复读③章文本）/
 * 样本不足如实说。LLM 建议：开放「提什么」不开放「拿什么当证据」——
 * 深读层锚真实记录 id 白名单落装，UI 以 AI badge 标注。
 * 布局对齐第一版建议横排先例（type 徽标 + 标题 + 为什么 + 依据入口）。
 */
const REC_TYPE_LABELS = {
  follow_up: '跟进',
  investigate: '验证',
  collect: '补证据',
  expectation_gap: '预期',
  ai_recommend: 'AI 建议',
}

function RecRow({ item, index, onTicketClick }) {
  return (
    <div className="space-y-1 border-b border-ink-50 pb-3 last:border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-400">{index + 1}</span>
        <span
          className={`rounded-md px-1.5 py-0.5 text-xs ${item.isAiSuggested ? 'bg-amber-50 text-amber-700' : 'bg-ink-50 text-ink-600'}`}
        >
          {REC_TYPE_LABELS[item.type] || item.type}
        </span>
        <span className="text-sm font-medium text-ink-900">{item.title}</span>
      </div>
      <div className="text-sm leading-relaxed text-ink-800">{item.text}</div>
      {item.why ? (
        <div className="text-xs leading-relaxed text-ink-500">
          <span className="text-ink-400">为什么：</span>{item.why}
        </div>
      ) : null}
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
          <Typography.Text type="secondary" className="text-xs">建议由规则层对账产出；AI 建议已标注，依据锚定真实记录与举措</Typography.Text>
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
