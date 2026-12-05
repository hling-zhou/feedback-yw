import { useEffect, useState } from 'react'
import { Button, Collapse, Tag, Typography } from 'antd'
import { Link, useNavigate } from 'react-router-dom'
import { ACTION_ITEM_STATUS_LABELS } from '../../domain/actionItem.js'
import { resolveClusterFeedbacksNavigation } from '../../lib/feedbackTicketIdSet.js'
import { ensureTopicAnalysis } from '../../lib/topicAnalysis/buildTopicAnalysisChapters.js'
import { TOPIC_SOURCE_LABELS } from '../../lib/topicAnalysis/constants.js'
import { DATA_SOURCE_LABELS } from '../../domain/enums.js'
import { maskPhoneInText } from '../../lib/customerMask.js'
import TopicFocusActions from './TopicFocusActions.jsx'
import { Bar, BarChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

/**
 * 展示层自由文本脱敏单源（P0-②，对齐 V2 bodyText 同判据）：原话/摘要/叙述类文本
 * 出口统一手机号打码——客户名（企业/机构）明文口径不变，仅手机号正则。
 * @param {string} value
 */
function bodyText(value) {
  return maskPhoneInText(value)
}

const PRIORITY_STYLES = {
  P0: 'bg-red-600 text-white',
  P1: 'bg-amber-100 text-amber-950',
  P2: 'bg-ink-100 text-ink-700' }

const REC_TYPE_LABELS = {
  collect: '补证据',
  split: '拆专题',
  follow_up: '跟进库存',
  investigate: '核查',
  observe: '观察',
  expectation_gap: '预期落差' }

// 五段结构导航（12-05 拍板重写，docs/PLAN-专题分析报告优化-实现计划.md）：
// ① 结论（T1 唯一强调卡，10 秒决策）→ ② 客户在说什么（原话主菜，2 分钟理解）
// → ③ 为什么发生（机制主叙事+其他可能原因≤2）→ ④ 建议怎么办 → ⑤ 证据与数据（T3 按需备查）。
// 「规模与结构」「哪里不一样」不再是独立章：对比信号就地归位
// （基线占比→①严重度行、来源共振→②语境行、环比明细→⑤证据层）。
// quantitative 章随撤（月度图挪①、维度切面挪⑤ dims 面板——dims 面板本就全量承载）。
const CHAPTERS = [
  { id: 'conclusion', label: '结论' },
  { id: 'qualitative', label: '客户在说什么' },
  { id: 'why-happened', label: '为什么发生' },
  { id: 'recommendations', label: '建议怎么办' },
  { id: 'evidence', label: '证据与数据' },
]

/**
 * @param {any} analysis
 */
function visibleChapters(analysis) {
  return CHAPTERS
}

// 证据层面板 key 单源（label 写在 Collapse items 里；openEvidence / 全部展开均以 key 判定）
// compare 面板（12-05）：环比明细从「哪里不一样」章归位至此。
const EVIDENCE_PANEL_KEYS = ['dims', 'quotes', 'side', 'cross', 'compare', 'sources']

function percent(share) {
  return `${Math.round((Number(share) || 0) * 100)}%`
}

function confidenceLabel(badge) {
  if (badge === 'split') return '建议拆分'
  if (badge === 'high') return '高置信'
  if (badge === 'medium') return '中置信'
  return '低置信'
}

function shortTicket(id) {
  const value = String(id || '')
  return value.length > 10 ? value.slice(-6) : value
}

function clusterAnchor(key) {
  return `quote-cluster-${String(key || 'other').replace(/\s+/g, '-')}`
}

function scrollToId(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function shareLine(item) {
  const matched = String(item.support || '').match(/(\d+)\s*\/\s*(\d+)/)
  if (matched) return `${matched[1]} / ${matched[2]}${item.share ? ` · ${percent(item.share)}` : ''}`
  if (item.share) return percent(item.share)
  return item.support || ''
}

function counterLine(counter) {
  const text = String(counter || '').replace(/^反证：/, '').replace(/^同时，/, '')
  return text ? `同时还有${text}` : ''
}

function groupCrossRows(rows = []) {
  const groups = []
  const index = new Map()
  for (const row of rows) {
    const key = row.a || '未分类'
    let group = index.get(key)
    if (!group) {
      group = { name: key, rows: [] }
      index.set(key, group)
      groups.push(group)
    }
    group.rows.push(row)
  }
  return groups
}

function topCrossCell(tables = []) {
  let top = null
  for (const table of tables) {
    for (const row of table.rows || []) {
      if (!top || row.count > top.count) top = { ...row, title: table.title }
    }
  }
  return top
}

/** 趋势对比条：近期 vs 基线月均双横条 + 倍率结论（L1 决策层核心视觉） */
function TrendCompare({ recentAvg, baselineAvg }) {
  if (recentAvg == null || baselineAvg == null) return null
  const ratio = baselineAvg > 0 ? recentAvg / baselineAvg : null
  const maxValue = Math.max(recentAvg, baselineAvg) || 1
  const trendClass = ratio != null && ratio > 1.2 ? 'bg-red-500' : ratio != null && ratio < 0.7 ? 'bg-teal-500' : 'bg-sky-500'
  return (
    <div className="mt-4 rounded-lg bg-ink-50/60 p-3">
      <div className="flex justify-between text-xs text-ink-500">
        <span>近期月均 {recentAvg.toFixed(1)} 条</span>
        <span>基线月均 {baselineAvg.toFixed(1)} 条</span>
      </div>
      <div className="mt-2 space-y-1.5">
        <div className="h-2 overflow-hidden rounded-full bg-ink-100">
          <div className={`h-full rounded-full ${trendClass}`} style={{ width: `${(recentAvg / maxValue) * 100}%` }} />
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-ink-100">
          <div className="h-full rounded-full bg-ink-300" style={{ width: `${(baselineAvg / maxValue) * 100}%` }} />
        </div>
      </div>
      {ratio != null ? (
        <div className={`mt-2 text-xs ${ratio > 1.2 ? 'text-red-600' : 'text-ink-500'}`}>
          近期约为基线的 {ratio.toFixed(1)} 倍{ratio > 1.2 ? '，在加重' : ratio < 0.7 ? '，在收敛' : ''}
        </div>
      ) : (
        <div className="mt-2 text-xs text-ink-500">基线月均为 0，无对比基准</div>
      )}
    </div>
  )
}

function ShareBars({ rows = [] }) {
  const max = Math.max(...rows.map((row) => row.count), 1)
  return (
    <div className="space-y-2">
      {rows.map((row) => (
        <div key={row.name}>
          <div className="mb-1 flex justify-between gap-2 text-xs text-ink-500">
            <span className="truncate">{row.name}</span>
            <span>{row.count}</span>
          </div>
          <div className="h-1.5 rounded-full bg-ink-100">
            <div className="h-full rounded-full bg-sky-500" style={{ width: `${(row.count / max) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * 依据链（P1 改造）：点击后先展开 L3 证据层对应面板，再展开工单号按钮组——
 * 原「发生了什么」与「为什么发生」两条章节跳转链接收编于此。
 */
function EvidenceLinks({ sourceIds = [], onTicketClick, onOpenEvidence }) {
  const [open, setOpen] = useState(false)
  if (!sourceIds.length) return null
  return (
    <div className="mt-2">
      <Button
        type="link"
        size="small"
        className="!h-auto !px-0 text-xs"
        onClick={() => { onOpenEvidence?.(); setOpen((value) => !value) }}
      >
        依据 {sourceIds.length} 条
      </Button>
      {open ? (
        <div className="mt-1 flex flex-wrap gap-2">
          {sourceIds.map((id) => (
            <Button key={id} size="small" onClick={() => onTicketClick?.(id)}>
              {shortTicket(id)}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function QuoteRow({ quote, onTicketClick }) {
  return (
    <div className="border-b border-ink-50 py-3 last:border-0">
      <div className="text-xs text-ink-400">{quote.sourceLabel || '记录'}</div>
      <Typography.Paragraph ellipsis={{ rows: 2 }} className="!mb-1 !mt-1 !text-sm">{bodyText(quote.text)}</Typography.Paragraph>
      <div className="flex flex-wrap gap-3 text-xs">
        <Button type="link" size="small" className="!h-auto !px-0" onClick={() => onTicketClick?.(quote.recordId || quote.id || quote.ticketId)}>
          查看
        </Button>
        {quote.href ? <Link to={quote.href}>在反馈库打开</Link> : null}
      </div>
    </div>
  )
}

/**
 * 证据代表选取（P1-⑤，同构 V2 representativeEvidence）：簇内代表引语不再直取
 * 第一条——①与回访/溯源已关联的记录优先（quoteId 命中 qualitativeChapter.visits
 * 的溯源 id）；②命中有信息量关键词（不满/未解决/缺陷/故障/异常等）优先；
 * ③回退首条非空。保证报告头呈现的是最有信息量的一条。
 * @param {object[]} quotes
 * @param {object} qualitativeChapter
 */
const REPRESENTATIVE_EVIDENCE_RE = /不满|未解决|需要优化|缺陷|故障|异常|投诉|处理慢|不生效|失败/

function representativeQuote(quotes = [], qualitativeChapter = {}) {
  if (!quotes.length) return null
  const linkedIds = new Set(
    (qualitativeChapter.visits || []).map((visit) => visit.id).filter(Boolean).map(String),
  )
  return quotes.find((quote) => linkedIds.has(String(quote.recordId || quote.id)))
    || quotes.find((quote) => REPRESENTATIVE_EVIDENCE_RE.test(String(quote.text || '')))
    || quotes[0]
}

/** L2 原话簇摘要：代表原话 1 条 + 全量入口（全量收编到 L3 quotes 面板） */
function QuoteCluster({ group, onTicketClick, onOpenEvidence, qualitativeChapter }) {
  const representative = representativeQuote(group.quotes, qualitativeChapter)
  return (
    <div id={clusterAnchor(group.key)} className="scroll-mt-20">
      <div className="mb-1 text-xs text-ink-500">{group.key} · {group.count} 条</div>
      {representative ? <QuoteRow quote={representative} onTicketClick={onTicketClick} /> : null}
      {(group.quotes?.length || 0) > 1 ? (
        <Button
          type="link"
          size="small"
          className="!h-auto !px-0 text-xs"
          onClick={() => { onOpenEvidence?.('quotes'); scrollToId(clusterAnchor(group.key)) }}
        >
          在证据层查看全部 {group.quotes.length} 条
        </Button>
      ) : null}
    </div>
  )
}

/**
 * L2/L3 通用章头：page-card-header 体系（14px/600），替代 antd 五级标题当卡片标题的旧写法
 * （UI 规范 §3 卡片标题字号拍板，TopicBriefView 存量随本次重构清，§6 表同步）。
 */
function Chapter({ id, title, aside = null, children }) {
  return (
    <section id={id} className="page-card scroll-mt-20 space-y-3">
      <div className="page-card-header">
        <span className="flex items-center gap-2">
          <span className="h-4 w-[3px] rounded-full bg-ink-300" aria-hidden="true" />
          <span className="page-card-title">{title}</span>
        </span>
        {aside}
      </div>
      {children}
    </section>
  )
}

function GroupedCrossTable({ table }) {
  const groups = groupCrossRows(table.rows)
  const max = Math.max(...(table.rows || []).map((row) => row.count), 1)
  return (
    <div>
      <div className="mb-2 text-xs text-ink-500">{table.title}</div>
      {groups.map((group) => (
        <div key={group.name} className="mb-3">
          <div className="mb-1 text-sm font-medium">{group.name}</div>
          {group.rows.map((row) => (
            <div key={`${row.a}-${row.b}`} className="flex items-center gap-3 py-0.5 text-sm">
              <span className="min-w-0 flex-1 truncate text-ink-600">{row.b}</span>
              <span className="w-8 text-right text-ink-500">{row.count}</span>
              <div className="h-1 w-16 rounded-full bg-ink-100">
                <div className="h-full rounded-full bg-sky-500" style={{ width: `${(row.count / max) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * @param {{ brief: object, settings?: object, onTicketClick?: Function, assignments?: any[], canEditAssignments?: boolean, onAddAssignment?: (item: any) => void, onUpdateAssignment?: (id: string, patch: any) => void, onRemoveAssignment?: (id: string) => void }} props
 */
export default function TopicBriefView({ brief, onTicketClick, assignments = [], canEditAssignments = false, onAddAssignment, onUpdateAssignment, onRemoveAssignment }) {
  const navigate = useNavigate()
  const [activeId, setActiveId] = useState('conclusion')
  const [openPanels, setOpenPanels] = useState([])
  const resolved = brief ? ensureTopicAnalysis(brief) : null
  const decision = resolved?.decision

  useEffect(() => {
    if (!decision) return undefined
    const root = document.querySelector('.app-shell-main')
    const observer = new IntersectionObserver((entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)
      if (visible[0]?.target?.id) setActiveId(visible[0].target.id)
    }, { root, rootMargin: '-15% 0px -65% 0px', threshold: [0.1, 0.25, 0.5] })
    for (const item of visibleChapters(resolved?.analysis)) {
      const node = document.getElementById(item.id)
      if (node) observer.observe(node)
    }
    return () => observer.disconnect()
  }, [decision, resolved])

  if (!brief) return null
  if (!decision) {
    return <div className="page-card"><Typography.Text type="secondary">该报告为旧版结构，请按系统数据重算后查看决策简报。</Typography.Text></div>
  }
  const { urgency, action, qualitative, attribution, metrics } = decision
  const analysis = resolved.analysis || {}
  const quantitative = analysis.quantitative || {}
  const qualitativeChapter = analysis.qualitative || {}
  const why = analysis.whyHappened || {}
  // 对比信号（12-05 撤章归位）：优先 signalPack 原始数据；旧 brief 残留的
  // analysis.comparisons 忽略——不再有章消费它，环比明细由 compare 面板展示。
  const signalPackComparisons = resolved?.signalPack?.comparisons || null
  const insight = analysis.insight || null
  // P3 LLM 判断层消费：conclusion 优先（AI 角标在 JSX），回退规则文案；
  // 假说按 hypothesisOrder 重排（LLM 只重排不增删，非法 id 已在 applyInsightResult 剔除）。
  const conclusionText = insight?.conclusion || qualitative.text
  const attributionText = insight?.conclusion || attribution.text
  const hypothesisItems = insight?.hypothesisOrder?.length
    ? [...(why.hypotheses?.items || [])].sort(
      (a, b) => insight.hypothesisOrder.indexOf(a.id) - insight.hypothesisOrder.indexOf(b.id),
    )
    : (why.hypotheses?.items || [])
  const recommendations = analysis.recommendations || []
  const monthData = Object.entries(quantitative.monthCounts || metrics.monthCounts || {}).map(([month, count]) => ({
    month: month.slice(5),
    count }))
  const sourceMix = quantitative.sourceMix || Object.entries(resolved.scope?.countsBySource || {}).map(([name, count]) => ({ name, count }))
  const libraryCount = (resolved.sources || []).filter((row) => row.ticketId).length
  const crossTop = topCrossCell(why.crossTabs)
  const sampleTotal = quantitative.sentiment?.total || metrics.total || 0
  const quoteLead = insight?.happenedNarrative || analysis.narrative || qualitativeChapter.facts?.[0]?.text || qualitative.text
  const sideEvidence = Boolean(
    qualitativeChapter.visits?.length || qualitativeChapter.supplements?.length || qualitativeChapter.gaps?.length,
  )

  const openLibrary = () => {
    const ticketIds = (resolved.sources || []).map((row) => row.ticketId).filter(Boolean)
    const nav = resolveClusterFeedbacksNavigation({ ticketIds })
    navigate(nav.href)
  }

  /** 展开证据层指定面板（非法 key 回退 dims）并滚动到证据层锚点 */
  const openEvidence = (panelKey = 'dims') => {
    const key = EVIDENCE_PANEL_KEYS.includes(panelKey) ? panelKey : 'dims'
    setOpenPanels((prev) => (prev.includes(key) ? prev : [...prev, key]))
    scrollToId('evidence')
  }

  /** EvidenceLinks 的「依据 N 条」点击：dims 面板承载维度/事实类依据 */
  const openEvidenceFromLinks = () => openEvidence('dims')

  return (
    <div className="space-y-4">
      <section id="conclusion" className="page-card scroll-mt-20 space-y-3 !p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center rounded-md px-2.5 py-0.5 text-lg font-semibold ${PRIORITY_STYLES[urgency.level] || PRIORITY_STYLES.P2}`}>
            {urgency.level || 'P2'}
          </span>
          <span className="text-sm font-medium text-ink-900">{urgency.label || '持续观察'}</span>
          {(urgency.signals || []).map((signal) => <Tag key={signal}>{signal}</Tag>)}
          {insight ? <Tag color="purple" className="!m-0">AI 判断</Tag> : null}
          <span className="text-xs text-ink-400">{confidenceLabel(qualitative.confidence)}</span>
        </div>

        <p className="text-[17px] font-medium leading-relaxed text-ink-900">{bodyText(conclusionText)}</p>

        <div className="grid gap-3 border-t border-ink-100 pt-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ['做什么', action.what],
            ['谁来做', action.owner],
            ['多急', action.when],
            ['怎么验证', action.verify],
          ].map(([label, value]) => (
            <div key={label}>
              <Typography.Text type="secondary" className="text-xs">{label}</Typography.Text>
              <div className="mt-0.5 text-sm font-medium text-ink-900">{value || '—'}</div>
            </div>
          ))}
        </div>

        <TopicFocusActions
          recommendations={recommendations}
          assignments={assignments}
          inventoryOpenCount={quantitative.inventory?.open || metrics.openActionCount || 0}
          canEdit={canEditAssignments}
          onAddAssignment={onAddAssignment}
          onUpdateAssignment={onUpdateAssignment}
          onRemoveAssignment={onRemoveAssignment}
        />

        <div className="flex flex-wrap items-center gap-1.5" data-testid="source-mix">
          <span className="rounded-md bg-ink-50 px-2 py-0.5 text-xs text-ink-600">规模 <b className="font-medium">{metrics.total} 条</b></span>
          <span className={`rounded-md px-2 py-0.5 text-xs ${metrics.negativeRate >= 0.3 ? 'bg-red-50 text-red-600' : 'bg-ink-50 text-ink-600'}`}>负向 <b className="font-medium">{metrics.negative}（{Math.round((metrics.negativeRate || 0) * 100)}%）</b></span>
          <span className="rounded-md bg-ink-50 px-2 py-0.5 text-xs text-ink-600">近期 vs 基线 <b className="font-medium">{metrics.recentAvg == null ? '—' : `${metrics.recentAvg.toFixed(1)} / ${metrics.baselineAvg.toFixed(1)}`}</b></span>
          <span className="rounded-md bg-ink-50 px-2 py-0.5 text-xs text-ink-600">开放举措 <b className="font-medium">{metrics.openActionCount}</b></span>
          {/* 基线占比归位行（12-05 撤「哪里不一样」章）：同产品占比是严重度信号，属①决策层 */}
          {(() => {
            const cmp = signalPackComparisons
            const baseline = cmp?.productBaseline
            if (!baseline?.sampleSize) return null
            const productTotal = baseline.sampleSize + (cmp.topicRecentCount || 0)
            const share = productTotal > 0 ? (cmp.topicRecentCount || 0) / productTotal : null
            return share != null ? (
              <span className="rounded-md bg-ink-50 px-2 py-0.5 text-xs text-ink-600" title="本专题近期记录占同产品全部记录的比例（基线 = 同产品其他问题）">
                占同产品 <b className="font-medium">{Math.round(share * 100)}%</b>{baseline.sparse ? <span className="text-amber-600">（基线样本不足）</span> : null}
              </span>
            ) : null
          })()}
          {resolved.scope?.scopeExclusions?.excluded > 0 ? (
            <Tag
              className="!m-0"
              color="default"
              title="样本口径：与推荐选题同判据，用后即评中「10 分且无负面反馈」的记录不计入本报告"
            >
              已过滤满分无负面 {resolved.scope.scopeExclusions.excluded} 条
            </Tag>
          ) : null}
          {sourceMix.map((row) => (
            <span key={row.name} className="rounded-md bg-ink-50 px-2 py-0.5 text-xs text-ink-600">{row.name} <b className="font-medium">{row.count}</b></span>
          ))}
        </div>

        <div className="text-xs text-ink-500">
          归因线索：{attributionText}（{confidenceLabel(attribution.confidence)}）
        </div>

        <TrendCompare recentAvg={metrics.recentAvg} baselineAvg={metrics.baselineAvg} />
        {monthData.length ? (
          <div>
            <div className="h-28">
              <ResponsiveContainer>
                <BarChart data={monthData}>
                  <XAxis dataKey="month" tickLine={false} axisLine={false} fontSize={12} />
                  <YAxis hide />
                  <Tooltip />
                  <Bar dataKey="count" fill="#38bdf8" radius={[2, 2, 0, 0]} />
                  {signalPackComparisons?.productBaseline && !signalPackComparisons.productBaseline.sparse
                    && Number.isFinite(Number(signalPackComparisons.productBaseline.recentAvg)) && signalPackComparisons.productBaseline.recentAvg > 0 ? (
                    <ReferenceLine
                      y={signalPackComparisons.productBaseline.recentAvg}
                      stroke="#94a3b8"
                      strokeDasharray="4 3"
                      label={{ value: `同产品其他问题月均 ${signalPackComparisons.productBaseline.recentAvg.toFixed(1)}`, position: 'insideTopRight', fontSize: 10, fill: '#64748b' }}
                    />
                  ) : null}
                </BarChart>
              </ResponsiveContainer>
            </div>
            {signalPackComparisons?.productBaseline && !signalPackComparisons.productBaseline.sparse && signalPackComparisons.productBaseline.recentAvg > 0 ? (
              <div className="text-xs text-ink-400">虚线为同产品其他问题近期月均基线（样本 {signalPackComparisons.productBaseline.sampleSize} 条）</div>
            ) : null}
          </div>
        ) : null}
      </section>

      <nav aria-label="报告章节" className="page-sticky-chrome flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {visibleChapters(analysis).map((item) => (
          <a
            key={item.id}
            href={`#${item.id}`}
            className={activeId === item.id ? 'font-medium text-ink-900' : 'text-ink-500 hover:text-ink-800'}
            onClick={(event) => { event.preventDefault(); scrollToId(item.id) }}
          >
            {item.label}
          </a>
        ))}
      </nav>

      <Chapter
        id="qualitative"
        title="客户在说什么"
        aside={quantitative.splitSuggested ? <Tag color="orange">建议先拆专题</Tag> : null}
      >
        {quoteLead ? <p className="text-sm text-ink-800">{bodyText(quoteLead)}</p> : null}
        {(signalPackComparisons?.sourceResonance?.rows || []).length >= 2 ? (
          <p className="text-xs text-ink-500">
            多来源同时出现：{signalPackComparisons.sourceResonance.rows.map((row) => `${TOPIC_SOURCE_LABELS[row.sourceType] || DATA_SOURCE_LABELS[row.sourceType] || row.sourceType} ${row.count} 条（负向 ${Math.round(row.negativeRate * 100)}%）`).join('；')}。
          </p>
        ) : null}
        <ol className="space-y-2">
          {(qualitativeChapter.facts || []).map((fact, index) => (
            <li key={fact.id} className="flex gap-3 text-sm">
              <span className="w-4 shrink-0 text-xs text-ink-400">{index + 1}</span>
              <div>
                <div>{fact.text}</div>
                <EvidenceLinks sourceIds={fact.sourceIds} onTicketClick={onTicketClick} onOpenEvidence={openEvidenceFromLinks} />
              </div>
            </li>
          ))}
        </ol>
        {!qualitativeChapter.facts?.length ? <Typography.Text type="secondary">暂无足够事实判断。</Typography.Text> : null}
        {insight?.clusters?.length ? (
          <div className="space-y-4">
            <div className="text-xs text-ink-400">语义簇（AI 从原话归纳，标签仅概括不改变原文）</div>
            {insight.clusters.map((cluster) => (
              <div key={cluster.label} className="scroll-mt-20">
                <div className="mb-1 text-xs text-ink-500">{cluster.label} · {cluster.quoteIds.length} 条</div>
                {cluster.quoteIds
                  .map((id) => (resolved.quotes || []).find((quote) => String(quote.id) === id || String(quote.recordId) === id || String(quote.ticketId) === id))
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((quote) => <QuoteRow key={quote.id} quote={quote} onTicketClick={onTicketClick} />)}
                {cluster.quoteIds.length > 2 ? (
                  <Button type="link" size="small" className="!h-auto !px-0 text-xs" onClick={() => openEvidence('quotes')}>
                    在证据层查看全部 {cluster.quoteIds.length} 条
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {(qualitativeChapter.quoteGroups || []).length ? (
          <div className="space-y-4">
            {(qualitativeChapter.quoteGroups || []).map((group) => (
              <QuoteCluster key={group.key} group={group} onTicketClick={onTicketClick} onOpenEvidence={openEvidence} qualitativeChapter={qualitativeChapter} />
            ))}
          </div>
        ) : null}
        {sideEvidence ? (
          <Button type="link" size="small" className="!h-auto !px-0 text-xs" onClick={() => openEvidence('side')}>
            旁证与缺口（拜访 / 补充材料 / 待补充）在证据层
          </Button>
        ) : null}
      </Chapter>

      <Chapter id="why-happened" title="为什么发生" aside={<span className="text-xs text-ink-400">{why.disclaimer || '本章是机制假设，不是已证实根因。'}</span>}>
        {insight?.whyHappenedNarrative ? <p className="text-sm">{bodyText(insight.whyHappenedNarrative)}</p> : why.narrative ? <p className="text-sm">{bodyText(why.narrative)}</p> : null}
        <div>
          <div className="mb-2 text-xs text-ink-500">机制链条</div>
          <ol className="relative space-y-3 border-l border-ink-100 pl-5">
            {(why.chain || []).map((step, index) => (
              <li key={step.id} className={`relative ${step.missing ? 'opacity-70' : ''}`}>
                <span
                  aria-hidden="true"
                  className={`absolute -left-[23px] top-1 h-2.5 w-2.5 rounded-full border-2 ${step.missing ? 'border-ink-200 bg-white' : 'border-sky-500 bg-sky-100'}`}
                />
                <div className="text-xs text-ink-500">{step.label}{step.missing ? ' · 缺口' : ''}</div>
                <div className="mt-0.5 text-sm">{step.text}</div>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <div className="mb-1 text-xs text-ink-500">其他可能原因</div>
          <p className="mb-3 text-xs text-ink-400">{why.hypotheses?.note}</p>
          {hypothesisItems.map((item, index) => (
            <div key={item.id} className="border-b border-ink-50 py-3 last:border-0">
              <div className="text-xs text-ink-400">{index + 1}{insight && index === 0 ? ' · AI 置首' : ''}</div>
              <div className="mt-1 text-sm font-medium text-ink-900">{item.statement}</div>
              <div className="mt-1 text-sm text-ink-600">{shareLine(item)}</div>
              {item.counter ? <div className="mt-1 text-xs text-ink-400">{counterLine(item.counter)}</div> : null}
              <EvidenceLinks sourceIds={item.sourceIds} onTicketClick={onTicketClick} onOpenEvidence={openEvidenceFromLinks} />
            </div>
          ))}
          {!why.hypotheses?.items?.length ? <Typography.Text type="secondary">不给主因，只保留线索。</Typography.Text> : null}
        </div>
        {(why.crossTabs || []).length ? (
          <Button type="link" size="small" className="!h-auto !px-0 text-xs" onClick={() => openEvidence('cross')}>
            交叉核对（{why.crossTabs.length} 张表）在证据层
          </Button>
        ) : null}
      </Chapter>

      <Chapter id="recommendations" title="建议怎么办">
        <div className="space-y-3">
          {recommendations.map((item, index) => (
            <div key={item.id} className="grid gap-x-6 gap-y-2 border-b border-ink-50 pb-3 last:border-0 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_auto] sm:items-center">
              <div>
                <span className="mr-2 text-xs text-ink-400">{index + 1}</span>
                <span className="rounded-md bg-ink-50 px-1.5 py-0.5 text-xs text-ink-600">{REC_TYPE_LABELS[item.type] || item.type}</span>
                <div className="mt-1 text-sm font-medium text-ink-900">{bodyText(item.text || item.title)}</div>
              </div>
              <div className="text-xs leading-relaxed text-ink-500">
                <span className="text-ink-400">为什么：</span>{item.why}
              </div>
              <div className="sm:text-right">
                <EvidenceLinks sourceIds={item.sourceIds} onTicketClick={onTicketClick} onOpenEvidence={openEvidenceFromLinks} />
              </div>
            </div>
          ))}
        </div>
      </Chapter>

      <section id="evidence" className="page-card scroll-mt-20">
        <div className="page-card-header">
          <span className="page-card-title">证据与数据</span>
          <Button
            type="link"
            size="small"
            className="!h-auto !px-0 text-xs"
            onClick={() => setOpenPanels((prev) => (prev.length === EVIDENCE_PANEL_KEYS.length ? [] : [...EVIDENCE_PANEL_KEYS]))}
          >
            {openPanels.length === EVIDENCE_PANEL_KEYS.length ? '全部收起' : '全部展开'}
          </Button>
        </div>
        <Collapse
          activeKey={openPanels}
          onChange={(keys) => setOpenPanels(Array.isArray(keys) ? keys : [keys])}
          items={[
            {
              key: 'dims',
              label: '各维度明细',
              children: (
                <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
                  {(quantitative.structures || []).map((block) => (
                    <div key={block.key}>
                      <Typography.Text type="secondary" className="mb-2 block text-xs">{block.title}</Typography.Text>
                      <ShareBars rows={block.rows} />
                    </div>
                  ))}
                </div>
              ) },
            {
              key: 'quotes',
              label: '全部用户原话',
              children: (
                <div className="quote-list">
                  {(qualitativeChapter.quoteGroups || []).flatMap((group) => group.quotes || []).map((quote) => (
                    <QuoteRow key={quote.id} quote={quote} onTicketClick={onTicketClick} />
                  ))}
                </div>
              ) },
            {
              key: 'side',
              label: '旁证与缺口',
              children: (
                <div className="space-y-3 text-sm">
                  {(qualitativeChapter.visits || []).slice(0, 3).map((visit) => (
                    <div key={visit.id}>{visit.customerName || '未具名客户'}：{bodyText(visit.text)}</div>
                  ))}
                  {(qualitativeChapter.visits || []).length > 3 ? <div className="text-xs text-ink-400">其余 {(qualitativeChapter.visits || []).length - 3} 条在依据与口径</div> : null}
                  {(qualitativeChapter.supplements || []).map((item) => (
                    <div key={item.id}>{item.fileName ? `${item.fileName}：` : ''}{bodyText(item.text)}</div>
                  ))}
                  {(qualitativeChapter.gaps || []).map((gap) => (
                    <div key={gap} className="text-ink-500">{gap}</div>
                  ))}
                </div>
              ) },
            {
              key: 'cross',
              label: '交叉核对',
              children: (
                <div className="space-y-4">
                  {crossTop ? (
                    <p className="text-sm">
                      {crossTop.a} × {crossTop.b} 最密（{crossTop.count}{sampleTotal ? ` / ${sampleTotal}` : ''}）
                    </p>
                  ) : null}
                  {(why.crossTabs || []).map((table) => (
                    <GroupedCrossTable key={table.key} table={table} />
                  ))}
                </div>
              ) },
            {
              key: 'compare',
              label: '环比与对比明细',
              children: (
                <div className="space-y-2 text-sm">
                  {(signalPackComparisons?.monthOverMonth || []).map((row) => (
                    <div key={`${row.month}-${row.prev}`} className="flex gap-3">
                      <span className="w-20 shrink-0 text-ink-500">{row.month}</span>
                      <div className="min-w-0">
                        <span className="text-ink-800">{row.count} 条（较上月 {row.delta > 0 ? '+' : ''}{row.delta}）</span>
                        {row.importBatchArtifact ? <span className="ml-2 text-xs text-amber-600">含批量导入影响，波动多为导入节奏，非业务变化</span> : null}
                      </div>
                    </div>
                  ))}
                  {signalPackComparisons?.productBaseline?.sampleSize ? (
                    <div className="text-xs text-ink-500">
                      同产品其他问题近期月均 {Number(signalPackComparisons.productBaseline.recentAvg || 0).toFixed(1)} 条（样本 {signalPackComparisons.productBaseline.sampleSize} 条{signalPackComparisons.productBaseline.sparse ? '，基线样本不足，仅作方向参考' : ''}）
                    </div>
                  ) : null}
                  {!signalPackComparisons?.monthOverMonth?.length && !signalPackComparisons?.productBaseline?.sampleSize ? (
                    <Typography.Text type="secondary">当前周期无可用对比数据。</Typography.Text>
                  ) : null}
                </div>
              ) },
            {
              key: 'sources',
              label: '依据与口径',
              children: (
                <div className="space-y-4">
                  <div className="text-xs text-ink-500">
                    <div>口径：{resolved.scope?.matchNote || '—'}</div>
                    <div>为何现在看：{resolved.whyNow || '—'}</div>
                  </div>
                  {resolved.actions?.length ? (
                    <div>
                      <Typography.Text type="secondary" className="text-xs">关联举措</Typography.Text>
                      {resolved.actions.map((item) => (
                        <div key={item.id} className="py-1 text-sm">
                          <Tag color="blue">{ACTION_ITEM_STATUS_LABELS[item.status] || item.status || '未标记'}</Tag>
                          {item.title}
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {(qualitativeChapter.visits || []).length > 3 ? (
                    <div>
                      <Typography.Text type="secondary" className="text-xs">其余拜访</Typography.Text>
                      {(qualitativeChapter.visits || []).slice(3).map((visit) => (
                        <div key={visit.id} className="py-1 text-sm">{visit.customerName || '未具名客户'}：{bodyText(visit.text)}</div>
                      ))}
                    </div>
                  ) : null}
                  {libraryCount ? (
                    <Button type="link" className="!h-auto !px-0" onClick={openLibrary}>
                      在反馈库查看全部 {libraryCount} 条
                    </Button>
                  ) : null}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="text-ink-500">
                          <th className="py-1 pr-3">来源</th>
                          <th className="py-1 pr-3">工单号</th>
                          <th className="py-1 pr-3">产品</th>
                          <th className="py-1 pr-3">客户</th>
                          <th className="py-1 pr-3">摘要</th>
                          <th className="py-1">操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(resolved.sources || []).map((source) => (
                          <tr key={source.id || source.ticketId} className="border-t border-ink-50 align-top">
                            <td className="py-2 pr-3">{source.sourceLabel}</td>
                            <td className="py-2 pr-3">{source.ticketId || source.id}</td>
                            <td className="py-2 pr-3">{source.product}</td>
                            <td className="py-2 pr-3">{source.customerName}</td>
                            <td className="py-2 pr-3">{bodyText(source.summary)}</td>
                            <td className="py-2">
                              <Button type="link" size="small" className="!h-auto !px-0" onClick={() => onTicketClick?.(source.ticketId || source.id)}>查看</Button>
                              {source.href ? <Link to={source.href} className="ml-2">在反馈库打开</Link> : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) },
          ]}
        />
      </section>
    </div>
  )
}
