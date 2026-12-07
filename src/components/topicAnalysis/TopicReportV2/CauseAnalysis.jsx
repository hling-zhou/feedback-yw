import { Button, Typography } from 'antd'
import ClampExpandText from './ClampExpandText.jsx'

/**
 * V2 ③章「为什么发生」——机制假说优先，线索直列降级。
 *
 * 信息结构：
 * 1 LLM 深读态——headline 升格 14px/500 头行 + 假说按解释力排序卡片化
 *   （12-07 拍板：主假说灰底 metric-card 卡、开放假说白底虚线卡）+ 人话陈述
 * 2 线索直列——根因线索（normalize 口径①占位剥离）+ 规则假说底稿
 * 3 不造假披露——LLM 未启用时如实标注缺口，禁模板句
 *
 * 数字铁律：×count 全部来自规则层（buildRuleHypotheses 可复算），
 * LLM 产物只重排/改写陈述，数字与佐证 id 白名单锁定。
 *
 * 前缀剥离（12-07 易读性拍板）：prompt 要求 LLM「必须标明这是假设」，产物行首
 * 带假设标记前缀——与「假说 N」序号 + 徽标 + 章副标题三重重复，渲染层剥之；
 * 诚实语义由章副标题「机制假说，非定论」+ 徽标承担。
 * 实测前缀形态（样本版+全量版两批 LLM 产出枚举，13:05/13:07 真机红字两轮补全）：
 * 标记层——「这是假设：」「（假设）」「(假设)」「假设这是」「假设：」「假设」（裸）；
 * 排名标签层——「解释力最强的机制：」「次级但关键的机制：」「解释力最弱、但
 * 提示统计口径问题的机制：」等「…的机制：」形态（排序语义已由假说 N 次序承载）。
 * 剥不掉（无前缀或形态不同）→ 原样显示，无害降级。不动 prompt、不动存量数据。
 */
const HYPOTHESIS_MARKER_RE = /^(?:这是假设[：:]?\s*|（假设）\s*|\(假设\)\s*|假设这是|假设[：:]\s*|假设)/
const MECHANISM_LABEL_RE = /^[^：:]{1,24}的机制[：:]\s*/

function stripHypothesisPrefix(statement) {
  const value = String(statement ?? '')
  const stripped = value.replace(HYPOTHESIS_MARKER_RE, '').replace(MECHANISM_LABEL_RE, '')
  return stripped || value
}

function HypothesisRow({ item, index, onTicketClick }) {
  const statement = stripHypothesisPrefix(item.statement)
  const metaParts = [`佐证 ${item.supportRecordIds.length} 条记录`]
  if (item.quoteIds?.length) metaParts.push(`原话 ${item.quoteIds.length} 条`)
  return (
    <div className="metric-card space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-400">假说 {index + 1}</span>
        {item.llmPolished ? (
          <span className="rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-600">LLM 改写</span>
        ) : null}
        <span className="ml-auto pl-2 text-xs text-ink-400">{metaParts.join(' · ')}</span>
      </div>
      <ClampExpandText
        text={statement}
        className="[&>p]:!mb-0 [&>p]:text-[13px] [&>p]:text-ink-800"
      />
      {item.supportRecordIds.length ? (
        <Button
          type="link"
          size="small"
          className="!h-auto !px-0 text-xs"
          onClick={() => onTicketClick?.(item.supportRecordIds[0])}
        >
          查看首条
        </Button>
      ) : null}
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
 * Wave1 ⑤ 四态文案映射（设计文档 §5 拍板表）——深读结果不再是「有/无」二值。
 * 旧报告无 deepReadState 字段 → fallback 原文案（不无据推断）。
 */
function deepReadFallbackText(deepReadState, deepReadError) {
  const errorText = deepReadError ? String(deepReadError).slice(0, 80) : ''
  switch (deepReadState) {
    case 'unavailable':
      return 'LLM 未配置，未启用深读——以下为规则层线索直列，不构成机制结论。'
    case 'failed':
      return `深读调用失败${errorText ? `（${errorText}）` : ''}——以下为规则层线索直列，不构成机制结论。`
    case 'invalid_output':
      return '深读产物未通过校验——以下为规则层线索直列，不构成机制结论。'
    default:
      return '机制深读未启用（LLM 未配置或未运行）——以下为规则层线索直列，不构成机制结论。'
  }
}

function OpenHypothesisRow({ item, index }) {
  const statement = stripHypothesisPrefix(item.statement)
  return (
    <div className="space-y-1.5 rounded-lg border border-dashed border-ink-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-ink-400">开放假说 {index + 1}</span>
        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-600">假设</span>
        <span className="ml-auto pl-2 text-xs text-ink-400">
          {item.evidenceIds?.length ? `锚定原话 ${item.evidenceIds.length} 条` : ''}
        </span>
      </div>
      <ClampExpandText
        text={statement}
        className="[&>p]:!mb-0 [&>p]:text-[13px] [&>p]:text-ink-800"
      />
    </div>
  )
}

/**
 * @param {{
 *   cause: {
 *     llm: null | {
 *       title: string, headline: string, evidenceIds: string[],
 *       hypotheses: any[], llmApplied: boolean,
 *       openHypotheses?: Array<{ statement: string, evidenceIds: string[], isHypothesis: boolean }>,
 *     },
 *     rootCauseLeads: Array<{ name: string, count: number }>,
 *     hypotheses: any[],
 *     problemRows: Array<{ key: string, count: number, recordIds: string[] }>,
 *     sceneRows: Array<{ key: string, count: number, recordIds: string[] }>,
 *     journeyRows: Array<{ key: string, count: number, recordIds: string[] }>,
 *   },
 *   deepReadState?: 'applied' | 'failed' | 'unavailable' | 'invalid_output',
 *   deepReadError?: string,
 *   onTicketClick?: (id: string) => void,
 * }} props
 */
export default function CauseAnalysis({ cause, deepReadState, deepReadError, onTicketClick }) {
  const deep = cause?.llm
  const hasDeep = Boolean(deep?.llmApplied)
  const ruleHypotheses = cause?.hypotheses || []
  const leads = cause?.rootCauseLeads || []
  const openHypotheses = (hasDeep && Array.isArray(deep.openHypotheses)) ? deep.openHypotheses : []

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
          <p className="text-[14px] font-medium leading-relaxed text-ink-900">{deep.headline}</p>
          <div className="space-y-3">
            {(deep.hypotheses || []).map((item, index) => (
              <HypothesisRow key={item.id} item={item} index={index} onTicketClick={onTicketClick} />
            ))}
          </div>
          {openHypotheses.length ? (
            <div className="space-y-3">
              <div className="text-xs text-ink-400">
                开放假说（维度外机制，由 LLM 深读提出、锚定输入原话——开放「提什么」，不开放「拿什么当证据」）
              </div>
              {openHypotheses.map((item, index) => (
                <OpenHypothesisRow key={`${item.statement.slice(0, 24)}-${index}`} item={item} index={index} />
              ))}
            </div>
          ) : null}
          <div className="text-xs text-ink-400">
            假说排序与陈述由 LLM 深读改写，佐证记录与计数来自规则层（可复算）。
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <Typography.Text type="secondary" className="text-xs">
            {deepReadFallbackText(deepReadState, deepReadError)}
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
