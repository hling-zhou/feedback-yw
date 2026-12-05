import { useState } from 'react'
import { Button, Collapse, Typography } from 'antd'
import { DATA_SOURCE_LABELS } from '../../../domain/enums.js'

/**
 * V2 ⑤证据折叠面板——L4 最低视觉层级，验证者按需展开。
 *
 * 信息结构（四个折叠组）：
 * 1 环比明细   —— 近 3 个月逐月 delta，尖峰月打标「含批量导入」（口径⑥）
 * 2 维度分布   —— problem（V2 键）/journey/场景/产品 四分布（口径②：无 journeyL1 冒充）
 * 3 记录构成   —— 按来源的样本构成（count + 负向数）
 * 4 样本卡     —— 总量/负向/客户数（与①卡同源）
 *
 * 数字铁律同①卡：全部规则层可复算，本层零 LLM 参与。
 */
const DIMENSION_LABELS = {
  problem: '问题类型（V2 口径）',
  journeyL1: '旅程阶段 L1',
  journeyL2: '旅程环节 L2',
  requestScene: '请求场景',
  product: '产品',
}

function sourceLabelOf(sourceType) {
  return DATA_SOURCE_LABELS[sourceType] || sourceType
}

function deltaText(delta) {
  if (delta > 0) return `+${delta}`
  return String(delta)
}

function deltaTone(delta) {
  if (delta > 0) return 'text-red-600'
  if (delta < 0) return 'text-ink-500'
  return 'text-ink-400'
}

/** 环比行（⑤面板）：month / count / delta / importBatchArtifact 打标 */
function MomRow({ row }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      <span className="w-16 shrink-0 text-ink-500">{row.month}</span>
      <span className="text-ink-800">{row.count} 条</span>
      <span className={`font-medium ${deltaTone(row.delta)}`}>
        环比 {deltaText(row.delta)}
      </span>
      {row.importBatchArtifact ? (
        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-600">含批量导入</span>
      ) : null}
    </div>
  )
}

/** 维度分布折叠组内容：name ×count 行 + 空态如实 */
function DimensionBlock({ labelKey, rows }) {
  if (!rows?.length) {
    return <Typography.Text type="secondary" className="text-xs">无数据（如实为空，不造假）</Typography.Text>
  }
  return (
    <div>
      <div className="mb-1 text-xs text-ink-400">{DIMENSION_LABELS[labelKey] || labelKey}</div>
      <div className="space-y-1">
        {rows.map((row) => (
          <div key={row.name} className="flex items-center gap-x-2 text-xs">
            <span className="min-w-0 flex-1 truncate text-ink-700">{row.name}</span>
            <span className="shrink-0 text-ink-400">×{row.count}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * @param {{
 *   panel: {
 *     monthOverMonth: Array<{ month: string, prev: string, count: number, delta: number, importBatchArtifact: boolean }>,
 *     spikeMonth: string | null,
 *     dimensions: Array<{ key: string, rows: Array<{ name: string, count: number }> }>,
 *     bySource: Array<{ sourceType: string, count: number, negative: number, negativeRate: number }>,
 *     sample: { total: number, negative: number, distinctCustomerCount: number },
 *   },
 * }} props
 */
export default function EvidencePanel({ panel }) {
  const [openPanels, setOpenPanels] = useState([])
  const momRows = panel?.monthOverMonth || []
  const dims = panel?.dimensions || []
  const bySource = panel?.bySource || []
  const sample = panel?.sample || { total: 0, negative: 0, distinctCustomerCount: 0 }

  const allKeys = ['mom', 'dims', 'sources', 'sample']
  const allOpen = openPanels.length === allKeys.length

  return (
    <section id="evidence-panel" className="page-card scroll-mt-20 space-y-3">
      <div className="page-card-header">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="page-card-title">⑤ 证据</span>
          <Typography.Text type="secondary" className="text-xs">按需展开验证</Typography.Text>
        </div>
        <Button
          type="link"
          size="small"
          className="!h-auto !px-0 text-xs"
          onClick={() => setOpenPanels(allOpen ? [] : [...allKeys])}
        >
          {allOpen ? '全部收起' : '全部展开'}
        </Button>
      </div>

      <Collapse
        activeKey={openPanels}
        onChange={(keys) => setOpenPanels(Array.isArray(keys) ? keys : [keys])}
        items={[
          {
            key: 'mom',
            label: `环比明细（近 ${momRows.length} 个月）`,
            children: momRows.length ? (
              <div className="space-y-1">
                {momRows.map((row) => <MomRow key={row.month} row={row} />)}
              </div>
            ) : (
              <Typography.Text type="secondary" className="text-xs">月份数不足 2 个，无法计算环比。</Typography.Text>
            ),
          },
          {
            key: 'dims',
            label: '维度分布',
            children: (
              <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
                {dims.length ? dims.map((dim) => (
                  <DimensionBlock key={dim.key} labelKey={dim.key} rows={dim.rows} />
                )) : (
                  <Typography.Text type="secondary" className="text-xs">无维度数据。</Typography.Text>
                )}
              </div>
            ),
          },
          {
            key: 'sources',
            label: '记录构成（按来源）',
            children: bySource.length ? (
              <div className="space-y-1">
                {bySource.map((row) => (
                  <div key={row.sourceType} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span className="min-w-0 flex-1 text-ink-700">{sourceLabelOf(row.sourceType)}</span>
                    <span className="text-ink-800">{row.count} 条</span>
                    {row.negative ? <span className="text-red-600">负向 {row.negative}</span> : null}
                    {row.negativeRate ? (
                      <span className="text-ink-400">（{Math.round(row.negativeRate * 100)}%）</span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <Typography.Text type="secondary" className="text-xs">无来源构成数据。</Typography.Text>
            ),
          },
          {
            key: 'sample',
            label: '样本卡',
            children: (
              <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-ink-500">
                <span>总量 {sample.total} 条</span>
                <span className={sample.negative ? 'text-red-600' : ''}>负向 {sample.negative} 条</span>
                <span>客户 {sample.distinctCustomerCount} 名</span>
              </div>
            ),
          },
        ]}
      />
    </section>
  )
}
