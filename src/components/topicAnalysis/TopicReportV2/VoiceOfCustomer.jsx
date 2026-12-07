import { Button, Typography } from 'antd'
import { DATA_SOURCE_LABELS } from '../../../domain/enums.js'
import ClampExpandText from './ClampExpandText.jsx'

/**
 * V2 ②章「客户在说什么」——原话主菜，统计佐证。
 *
 * 信息结构（从上到下）：
 * 1 语境行   —— 来源共振（「投诉 22 条 · 用后即评 3911 条」）+ 样本量 + 客户数 + 环比信号
 * 2 代表引述 —— 小节题头（12-07 拍板）+ 3-8 条真原话（引文体行式：底分隔 +
 *              三行截断就地展开；rawText 原文优先），每条带工单入口
 * 3 语义诉求簇 —— 规则首版动作词簇（每簇 ≤12 字标签 + 计数；LLM 精选层后续接入）
 * 4 未解决信号行 —— 原文缺失/身份缺失等如实披露（不造假）
 *
 * 视觉三轴（12-05 拍板）：字号五角色 / ink 四档 / 间距三档——本组件不越轴。
 * 12-07 行式拍板：引文不做卡片化（8 条并排样本，连排利于上下对比），
 * 吸收④章行式增益：小节题头 + 条目底分隔 border-b border-ink-50。
 */
function sourceLabelOf(sourceType) {
  return DATA_SOURCE_LABELS[sourceType] || sourceType
}

function QuoteRow({ quote, onTicketClick }) {
  return (
    <div className="space-y-1 border-b border-ink-50 pb-3 last:border-0">
      <ClampExpandText
        text={quote.text}
        threshold={120}
        className="border-l-2 border-ink-100 pl-3 [&>p]:!mb-0 [&>p]:text-[13px] [&>p]:text-ink-800"
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-3 text-xs text-ink-400">
        <span>{quote.sourceLabel || '记录'}</span>
        {quote.product ? <span>{quote.product}</span> : null}
        {quote.ticketId ? <span>{quote.ticketId}</span> : null}
        {quote.customerName ? <span>{quote.customerName}</span> : null}
        <Button type="link" size="small" className="!h-auto !px-0" onClick={() => onTicketClick?.(quote.recordId || quote.id || quote.ticketId)}>
          查看
        </Button>
      </div>
    </div>
  )
}

function ContextLine({ voice }) {
  const parts = []
  for (const row of voice.sourceResonance?.rows || []) {
    parts.push(`${sourceLabelOf(row.sourceType)} ${row.count} 条`)
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-500">
      <span>样本 {voice.total} 条</span>
      {voice.distinctCustomerCount ? <span>客户 {voice.distinctCustomerCount} 名</span> : null}
      {parts.length ? <span>{parts.join(' · ')}</span> : null}
      {voice.negativeRate ? <span>负向 {Math.round(voice.negativeRate * 100)}%</span> : null}
      {voice.corpus === 'full' ? null : (
        <Typography.Text type="secondary" className="text-xs">语料为摘要形态（原文升级待启用）</Typography.Text>
      )}
    </div>
  )
}

/**
 * @param {{
 *   voice: {
 *     total: number,
 *     negativeRate?: number,
 *     distinctCustomerCount?: number,
 *     monthCounts?: Record<string, number>,
 *     quotes: Array<Record<string, unknown> & { id: string, text?: string }>,
 *     quoteClusters: { key: string, count: number }[],
 *     sourceResonance: { rows: Array<{ sourceType: string, count: number }> },
 *     unresolvedSignals: string[],
 *     expectation: { count: number, total: number },
 *     corpus?: 'full' | 'list',
 *   },
 *   onTicketClick?: (id: string) => void,
 * }} props
 */
export default function VoiceOfCustomer({ voice, onTicketClick }) {
  const clusters = voice.quoteClusters || []
  const quotes = voice.quotes || []
  const signals = voice.unresolvedSignals || []

  return (
    <section id="voice-of-customer" className="page-card scroll-mt-20 space-y-3">
      <div className="page-card-header">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="page-card-title">② 客户在说什么</span>
          <Typography.Text type="secondary" className="text-xs">原话为主，统计为证</Typography.Text>
        </div>
      </div>

      <ContextLine voice={voice} />

      {quotes.length ? (
        <div className="space-y-1">
          <div className="text-xs text-ink-400">代表性原话（{quotes.length} 条）</div>
          <div className="space-y-3">
            {quotes.map((quote) => <QuoteRow key={quote.id} quote={quote} onTicketClick={onTicketClick} />)}
          </div>
        </div>
      ) : (
        <Typography.Text type="secondary" className="text-sm">
          当前周期未采集到客户原话。
        </Typography.Text>
      )}

      {clusters.length ? (
        <div className="space-y-1">
          <div className="text-xs text-ink-400">诉求集中在（按原话动作词归纳，标签不改变原文）</div>
          <div className="flex flex-wrap gap-2">
            {clusters.map((cluster) => (
              <span key={cluster.key} className="rounded bg-ink-50 px-2 py-0.5 text-xs text-ink-600">
                {cluster.key} ×{cluster.count}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {voice.expectation?.count ? (
        <div className="text-xs text-ink-400">
          {voice.expectation.count} 条原话含「我以为/承诺/应该」类期望表述——预期落差信号
        </div>
      ) : null}

      {signals.length ? (
        <div className="space-y-1 text-xs text-ink-400">
          {signals.map((signal) => <div key={signal}>{signal}</div>)}
        </div>
      ) : null}
    </section>
  )
}
