import { Link } from 'react-router-dom'
import { Button, Empty, Segmented, Space, Spin, Tag, Typography } from 'antd'
import { DATA_SOURCE_LABELS } from '../../domain/enums.js'
import { TOPIC_TYPE_LABELS, topicReportStatus } from '../../lib/topicAnalysis/constants.js'

/**
 * @param {{
 *   cards: object[],
 *   reports: object[],
 *   loading?: boolean,
 *   refreshing?: boolean,
 *   adoptingId?: string | null,
 *   typeFilter: string,
 *   onTypeFilter: (value: string) => void,
 *   onAdopt: (card: object) => void,
 *   onRefresh?: () => void,
 *   llmPolishing?: boolean,
 *   llmPolished?: boolean,
 *   generatedAt?: string | null,
 * }} props
 */
export default function TopicRecommendPanel({
  cards,
  reports,
  loading,
  refreshing,
  adoptingId,
  typeFilter,
  onTypeFilter,
  onAdopt,
  onRefresh,
  llmPolishing,
  llmPolished,
  generatedAt }) {
  const visible = typeFilter === 'all' ? cards : cards.filter((card) => card.type === typeFilter)
  // savedAt 是 ISO UTC 串（toISOString）——必须转浏览器本地时区再展示，直截字符串
  // 会显示成 UTC 时间（12-06 实测：北京 19:26 显示成 11:26）。先例 FieldEditorMeta
  // 的 new Date(...).toLocaleString 同理，此处保 YYYY-MM-DD HH:mm 格式。
  const generatedAtLabel = (() => {
    if (!generatedAt) return ''
    const d = new Date(generatedAt)
    if (Number.isNaN(d.getTime())) return ''
    const pad = (n) => String(n).padStart(2, '0')
    return `生成于 ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  })()

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Typography.Text type="secondary">
          近 6 个月投诉/咨询/用后即评综合推荐，无需选择周期。
          {generatedAtLabel ? ` ${generatedAtLabel}。` : null}
          {refreshing ? ' 正在刷新推荐…' : null}
          {llmPolishing ? ' 正在用 AI 精炼理由…' : null}
          {llmPolished && !llmPolishing && !refreshing ? ' 理由已经 AI 精炼。' : null}
        </Typography.Text>
        <Space size={8} wrap>
          {onRefresh ? (
            <Button
              size="small"
              loading={Boolean(refreshing)}
              disabled={Boolean(loading) || Boolean(refreshing)}
              onClick={onRefresh}
            >
              刷新推荐
            </Button>
          ) : null}
          <Segmented
            size="small"
            value={typeFilter}
            onChange={onTypeFilter}
            options={[{ label: '全部', value: 'all' }, ...Object.entries(TOPIC_TYPE_LABELS).map(([value, label]) => ({ label, value }))]}
          />
        </Space>
      </div>
      {loading ? (
        <Spin />
      ) : visible.length === 0 ? (
        <Empty description="近 6 个月暂无足够信号可推荐。可到「专题报告」新建专题。" />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {visible.map((rawCard) => {
            // 推荐卡是缓存自由形态对象（title/llmGenerated 等动态字段）——any 注解放行，
            // 同文件既有字段（card.title 等）历史基线同款错误随改随清不扩面
            const card = /** @type {any} */ (rawCard)
            const existing = reports.find((item) => (
              item.sourceRecommendationId === card.id
              || (card.mergeIds || []).includes(item.sourceRecommendationId)
            ))
            return (
              <div key={card.id} className="page-card-sm"><div className="page-card-header"><div>
                <Space wrap>
                  <Tag>{card.typeLabel}</Tag>
                  {card.llmGenerated ? <Tag color="purple">AI 聚题</Tag> : null}
                  <span className="text-base font-semibold text-ink-900">{card.title}</span>
                </Space>
              </div></div>
                {(card.scenarioLabels || []).length ? (
                  <Space wrap size={4} className="mb-2">
                    {card.scenarioLabels.map((label) => (
                      <Tag key={label} color="blue">{label}</Tag>
                    ))}
                  </Space>
                ) : null}
                <p className="text-sm text-ink-800">{card.intro || card.title}</p>
                <p className="mt-2 text-sm"><Typography.Text type="secondary">推荐理由：</Typography.Text>{card.whyNow}</p>
                <p className="mt-2 text-xs text-ink-500">
                  {card.periodLabel || '近6个月'} · {card.sampleSize || 0} 条
                  {Object.entries(card.countsBySource || {}).map(([type, count]) => (
                    ` · ${DATA_SOURCE_LABELS[type] || type} ${count}`
                  )).join('')}
                </p>
                <p className="mt-1 text-xs text-ink-400">
                  专题与样本由系统从近 6 个月反馈中抽样识别，纳入分析后按系统数据全量匹配。
                </p>
                {card.evidenceQuotes?.length ? (
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-ink-600">
                    {card.evidenceQuotes.map((quote) => (
                      <li key={`${quote.ticketId}-${quote.text}`}>
                        {quote.ticketId ? <Link to={quote.href}>{quote.ticketId}</Link> : null}
                        {quote.ticketId ? ' ' : null}
                        {quote.text}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-3">
                  {existing && topicReportStatus(existing) === 'generating' ? (
                    <Button disabled>生成中</Button>
                  ) : existing ? (
                    <Link to={`/topics/${existing.id}`}>
                      <Button>查看报告</Button>
                    </Link>
                  ) : (
                    <Button type="primary" loading={adoptingId === card.id} onClick={() => onAdopt(card)}>
                      纳入分析
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
