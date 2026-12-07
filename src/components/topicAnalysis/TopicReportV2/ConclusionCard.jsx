import { Typography } from 'antd'
import {
  Bar, BarChart, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'

/**
 * V2 ①结论卡——T1 全页唯一强调卡（10 秒决策）。
 *
 * 结构：P 级徽标 + 标题（人话/占位如实标注）+ 结论句（LLM 第三步接入，空则不渲染）
 *       + 四格数字（样本/负向/环比/占比——全部规则层可复算）+ 6 月趋势。
 *
 * 权重模型：!p-5 强调内边距 + 17px 标题（全页唯一）——视觉重量全页最高。
 */
function priorityLabel(priority) {
  if (priority === 'high') return { text: '重点关注', tone: 'bg-red-50 text-red-600' }
  return { text: '常规关注', tone: 'bg-ink-50 text-ink-500' }
}

/**
 * @param {{ label: string, value: string, hint?: string }} props
 */
function MetricCell({ label, value, hint }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-ink-400">{label}</div>
      <div className="text-sm font-medium text-ink-900">{value}</div>
      {hint ? <div className="text-xs text-ink-400">{hint}</div> : null}
    </div>
  )
}

function TrendChart({ monthCounts, spikeMonth }) {
  const months = Object.keys(monthCounts || {}).sort()
  if (months.length < 2) return null
  const data = months.map((month) => ({ month: month.slice(2), count: monthCounts[month] || 0, spike: month === spikeMonth }))
  const values = data.map((row) => row.count)
  const max = Math.max(...values)
  const min = Math.min(...values)
  return (
    <div className="h-24 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
          <XAxis dataKey="month" tick={{ fontSize: 12, fill: 'var(--ink-400, #9CA3AF)' }} axisLine={false} tickLine={false} />
          <YAxis hide domain={[Math.max(0, min - 1), max]} />
          <Tooltip
            formatter={(value, _name, entry) => {
              const spike = Boolean(entry?.payload?.spike)
              return [`${value} 条${spike ? '（含批量导入）' : ''}`, '记录数']
            }}
            labelFormatter={(label) => {
              const [y, m] = `20${label}`.split('-')
              return y && m ? `${y}年${Number(m)}月` : label
            }}
          />
          <ReferenceLine y={0} stroke="transparent" />
          <Bar dataKey="count" radius={[3, 3, 0, 0]}>
            {data.map((row) => (
              <Cell key={row.month} fill={row.spike ? '#F59E0B' : '#93C5FD'} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/**
 * @param {{
 *   conclusion: {
 *     priority: string,
 *     title: string,
 *     titlePolishedByLlm: boolean,
 *     headline: string,
 *     scenarios: string[],
 *     metrics: {
 *       sampleSize: number,
 *       negativeRate: number,
 *       recentCount: number,
 *       baselineCount: number,
 *       shareRatioText: string,
 *       shareSparse: boolean,
 *       sameProductTotal: number,
 *     },
 *     monthCounts: Record<string, number>,
 *     window: { recent: string[], baseline: string[] },
 *   },
 *   spikeMonth?: string | null,
 *   periodLabel?: string,
 * }} props
 */
export default function ConclusionCard({ conclusion, spikeMonth, periodLabel }) {
  const m = conclusion.metrics
  const badge = priorityLabel(conclusion.priority)
  const trend = m.recentCount - m.baselineCount
  const trendText = m.baselineCount
    ? (trend >= 0 ? `+${trend}` : `${trend}`)
    : '—'

  return (
    <section id="conclusion" className="page-card scroll-mt-20 !p-5 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded px-2 py-0.5 text-xs ${badge.tone}`}>{badge.text}</span>
        <span className="text-xs text-ink-400">{periodLabel || '近6个月'}</span>
        {conclusion.scenarios.includes('worsening') ? (
          <span className="rounded bg-amber-50 px-2 py-0.5 text-xs text-amber-600">趋势上行</span>
        ) : null}
      </div>

      <h1 className="text-[17px] font-medium leading-relaxed text-ink-900">
        {conclusion.title}
        {conclusion.titlePolishedByLlm ? null : (
          <Typography.Text type="secondary" className="ml-2 text-xs">（标题暂为标签直拼，未应用 LLM 命名）</Typography.Text>
        )}
      </h1>

      {conclusion.headline ? (
        <p className="text-sm leading-relaxed text-ink-700">{conclusion.headline}</p>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricCell label="样本量" value={`${m.sampleSize} 条`} />
        <MetricCell label="负向率" value={m.negativeRate ? `${Math.round(m.negativeRate * 100)}%` : '—'}
          hint={m.negativeRate ? `${m.sampleSize} 条中负向` : ''} />
        <MetricCell label="环比（近 4 月 vs 基线）" value={trendText}
          hint={`近期 ${m.recentCount} / 基线 ${m.baselineCount || 0}`} />
        <MetricCell label="占同产品" value={m.shareRatioText || '—'}
          hint={m.shareSparse ? '同产品样本不足 10 条' : `同产品全部 ${m.sameProductTotal} 条`} />
      </div>

      <TrendChart monthCounts={conclusion.monthCounts} spikeMonth={spikeMonth} />
    </section>
  )
}
