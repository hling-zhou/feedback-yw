import { Button, Typography } from 'antd'

/**
 * V2 ③章「为什么发生」——机制假说优先，线索直列降级。
 *
 * 信息结构：
 * 1 LLM 深读态——假说按解释力排序 + 人话陈述（llmApplied=true 才渲染此层）
 * 2 线索直列——根因线索（normalize 口径①占位剥离）+ 规则假说底稿
 * 3 不造假披露——LLM 未启用时如实标注缺口，禁模板句
 *
 * 数字铁律：×count 全部来自规则层（buildRuleHypotheses 可复算），
 * LLM 产物只重排/改写陈述，数字与佐证 id 白名单锁定。
 */
function HypothesisRow({ item, index, onTicketClick }) {
  return (
    <div className="border-l-2 border-ink-100 pl-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-xs text-ink-400">假说 {index + 1}</span>
        {item.llmPolished ? (
          <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-600">LLM 改写</span>
        ) : null}
      </div>
      <p className="!mb-1 text-[13px] leading-relaxed text-ink-800">{item.statement}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-400">
        <span>佐证 {item.supportRecordIds.length} 条记录</span>
        {item.quoteIds?.length ? <span>原话 {item.quoteIds.length} 条</span> : null}
        {item.supportRecordIds.length ? (
          <Button
            type="link"
            size="small"
            className="!h-auto !px-0"
            onClick={() => onTicketClick?.(item.supportRecordIds[0])}
          >
            查看首条
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function LeadRow({ lead }) {
  return (
    <div className="flex items-center gap-x-2 text-xs">
      <span className="min-w-0 flex-1 truncate text-ink-700">{lead.name}</span>
      <span className="shrink-0 text-ink-400">×{lead.count}</span>
    </div>
  )
}

/**
 * @param {{
 *   cause: {
 *     llm: null | {
 *       title: string, headline: string, evidenceIds: string[],
 *       hypotheses: any[], llmApplied: boolean,
 *     },
 *     rootCauseLeads: Array<{ name: string, count: number }>,
 *     hypotheses: any[],
 *     problemRows: Array<{ key: string, count: number, recordIds: string[] }>,
 *     sceneRows: Array<{ key: string, count: number, recordIds: string[] }>,
 *     journeyRows: Array<{ key: string, count: number, recordIds: string[] }>,
 *   },
 *   onTicketClick?: (id: string) => void,
 * }} props
 */
export default function CauseAnalysis({ cause, onTicketClick }) {
  const deep = cause?.llm
  const hasDeep = Boolean(deep?.llmApplied)
  const ruleHypotheses = cause?.hypotheses || []
  const leads = cause?.rootCauseLeads || []

  return (
    <section id="cause-analysis" className="page-card scroll-mt-20 space-y-3">
      <div className="page-card-header">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="page-card-title">③ 为什么发生</span>
          <Typography.Text type="secondary" className="text-xs">机制假说，非定论</Typography.Text>
        </div>
      </div>

      {hasDeep ? (
        <div className="space-y-3">
          <p className="text-sm leading-relaxed text-ink-800">{deep.headline}</p>
          <div className="space-y-3">
            {(deep.hypotheses || []).map((item, index) => (
              <HypothesisRow key={item.id} item={item} index={index} onTicketClick={onTicketClick} />
            ))}
          </div>
          <div className="text-xs text-ink-400">
            假说排序与陈述由 LLM 深读改写，佐证记录与计数来自规则层（可复算）。
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <Typography.Text type="secondary" className="text-xs">
            机制深读未启用（LLM 未配置或未运行）——以下为规则层线索直列，不构成机制结论。
          </Typography.Text>
          {ruleHypotheses.length ? (
            <div className="space-y-3">
              {ruleHypotheses.map((item, index) => (
                <HypothesisRow key={item.id} item={item} index={index} onTicketClick={onTicketClick} />
              ))}
            </div>
          ) : (
            <Typography.Text type="secondary" className="text-sm">当前样本未聚合出候选机制。</Typography.Text>
          )}
          {leads.length ? (
            <div className="space-y-1">
              <div className="text-xs text-ink-400">根因线索（占位语句已剥离，非定论）</div>
              <div className="space-y-1">{leads.map((lead) => <LeadRow key={lead.name} lead={lead} />)}</div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  )
}
