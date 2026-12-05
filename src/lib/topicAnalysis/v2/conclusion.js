/**
 * V2 ①结论 + ⑤证据面板数据装配（第二步）
 *
 * 分工铁律（12-05 拍板）：数字永远来自规则层可复算统计——本层每个数字
 * 都能被测试对拍复算。LLM 层（第三步接入）只命名、只翻译、只分组。
 *
 * ①卡四格数字出处（全部可对拍）：
 * - 样本量：voice.total（matched 数）
 * - 负向率：voice.negativeRate（isNegativeRecord 计数）
 * - 环比：analyzeTopicGroup window.recent vs baseline（既有单源）
 * - 占同产品占比：productShareRatio（normalize 口径⑤，matched vs 同产品全集）
 *
 * ⑤面板：环比明细（含 importBatchArtifact 打标）、维度分布、记录构成。
 */
import { analyzeTopicGroup, isNegativeRecord, recordMonthKey, recordProductName } from '../recommendTopics.js'
import { shiftYearMonth } from '../../../domain/insightPeriod.js'
import { detectImportSpikeMonth, productShareRatio } from './normalize.js'

/**
 * 判定窗（同第一版 decisionWindow 判据：≥6 月窗 4+基线，3-5 月对半分）。
 * @param {any} period
 * @param {any[]} matched
 */
export function decisionWindowV2(period, matched) {
  const recordMonths = matched.map(recordMonthKey).filter(Boolean).sort()
  const from = period?.fromMonth || period?.customFromMonth || recordMonths[0] || ''
  const to = period?.toMonth || period?.customToMonth || recordMonths.at(-1) || ''
  const all = []
  if (/^\d{4}-\d{2}$/.test(from) && /^\d{4}-\d{2}$/.test(to) && from <= to) {
    let month = from
    while (month <= to && all.length < 24) {
      all.push(month)
      month = shiftYearMonth(month, 1) || ''
    }
  }
  if (all.length >= 6) return { recent: all.slice(-4), baseline: all.slice(0, -4), all }
  if (all.length >= 3) {
    const split = Math.floor(all.length / 2)
    return { recent: all.slice(split), baseline: all.slice(0, split), all }
  }
  return { recent: [], baseline: [], all }
}

/**
 * ①卡数据装配。
 * @param {{
 *   topic: any,
 *   voice: any,
 *   records: any[],
 *   period?: any,
 *   actionItems?: any[],
 * }} input
 */
export function buildConclusionData({ topic, voice, records, period, actionItems = [] }) {
  const matched = (records || []).filter((record) => voice.matchedRecordIds.includes(String(record.id || '')))
  const window = decisionWindowV2(period, matched.length ? matched : (records || []))

  const analysis = analyzeTopicGroup(matched, window, topic, actionItems)

  // 占同产品占比（口径⑤）：同产品全集 = 窗口内该产品全部记录（含专题外）
  const topicProducts = new Set(matched.map(recordProductName).filter(Boolean))
  const sameProductAll = (records || []).filter((record) => {
    const product = recordProductName(record)
    return product && topicProducts.has(product)
  })
  const share = productShareRatio(matched.length, sameProductAll.length)

  // 标题：第二步占位态 = 规则标签直拼 + 如实标注 LLM 命名待启用（第三步接入后替换）
  const titleFallback = topic.type === 'customer'
    ? `客户 · ${topic.customerName || topic.customerCode || '未命名'}`
    : [topic.product, topic.problemKey].filter(Boolean).join(' · ')
  const titlePolishedByLlm = false

  const negativeCount = matched.filter(isNegativeRecord).length

  return {
    priority: analysis.priority ? 'high' : 'normal',
    scenarios: analysis.scenarios || [],
    score: analysis.score,
    title: titleFallback,
    titlePolishedByLlm,
    headline: '', // 结论句：第三步 LLM 接入；第二步空 = 渲染层不显示该行
    metrics: {
      sampleSize: matched.length,
      negativeRate: matched.length ? negativeCount / matched.length : 0,
      recentCount: (window.recent || []).reduce((sum, month) => sum + ((analysis.monthCounts || {})[month] || 0), 0),
      baselineCount: (window.baseline || []).reduce((sum, month) => sum + ((analysis.monthCounts || {})[month] || 0), 0),
      shareRatioText: share.ratioText,
      shareSparse: share.sparse,
      sameProductTotal: sameProductAll.length,
    },
    monthCounts: analysis.monthCounts || {},
    window: { recent: window.recent, baseline: window.baseline },
  }
}

/**
 * ⑤证据面板数据装配（环比明细 + 维度分布 + 样本构成）。
 * @param {{
 *   voice: any,
 *   conclusion: ReturnType<typeof buildConclusionData>,
 * }} input
 */
export function buildEvidencePanelData({ voice, conclusion }) {
  const monthCounts = conclusion.monthCounts || {}
  const months = Object.keys(monthCounts).sort()

  // 环比明细（近 3 个月）：口径⑥尖峰打标
  const spikeMonth = detectImportSpikeMonth(monthCounts)
  const momRows = []
  for (let i = Math.max(0, months.length - 3); i < months.length; i += 1) {
    const month = months[i]
    const prev = months[i - 1]
    if (!prev) continue
    momRows.push({
      month,
      prev,
      count: monthCounts[month] || 0,
      delta: (monthCounts[month] || 0) - (monthCounts[prev] || 0),
      importBatchArtifact: month === spikeMonth,
    })
  }

  const dims = []
  for (const [key, rows] of Object.entries(voice.dimensions || {})) {
    if (!Array.isArray(rows) || !rows.length) continue
    dims.push({ key, rows: rows.slice(0, 6) })
  }

  const bySource = (voice.sourceResonance?.rows || []).map((row) => ({
    sourceType: row.sourceType,
    count: row.count,
    negative: row.negative,
    negativeRate: row.negativeRate,
  }))

  return {
    monthOverMonth: momRows,
    spikeMonth,
    dimensions: dims,
    bySource,
    sample: {
      total: voice.total,
      negative: voice.negativeCount,
      distinctCustomerCount: voice.distinctCustomerCount,
    },
  }
}
