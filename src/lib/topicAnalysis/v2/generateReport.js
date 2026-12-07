/**
 * V2 报告生成入口——②章链路（第一步形态）。
 *
 * 核心差异（vs 第一版 generateReport）：
 * - 首屏记录仍是 fields:'list'（内存纪律）；collectVoiceEvidence 定型 matched 子集后
 *   用 adapter.listRecordsByIds 二次拉 fields:'full'——rawText 原文进引语与后续 LLM 深读。
 * - 保护三则（第一版 C 段设计资产，从0重建）：
 *   ① adapter 无 listRecordsByIds 能力 → 回退 list 形态（功能完整降级）；
 *   ② matched > 5000 → 放弃二次拉取（防全库灌内存）；
 *   ③ 拉取失败 → 静默回退 list 形态（报告不断供）。
 */
import { collectVoiceEvidence, recordMatchesTopic } from './collectEvidence.js'
import { buildCauseData } from './cause.js'
import { buildConclusionData, buildEvidencePanelData } from './conclusion.js'

/** 二次拉取上限：matched 通常几十~几百，超 5000 属异常专题（全库灌内存风险） */
const MAX_FULL_RECORDS = 5000

/**
 * matched 子集二次拉 full 语料。
 * @param {{ listRecordsByIds?: Function }} adapter
 * @param {string[]} ids
 * @returns {Promise<object[]>} 拉不到返回 []（三保护则生效时）
 */
export async function loadFullRecordsForEvidence(adapter, ids) {
  if (typeof adapter?.listRecordsByIds !== 'function') return []
  const validIds = (ids || []).filter(Boolean)
  if (!validIds.length || validIds.length > MAX_FULL_RECORDS) return []
  try {
    const records = await adapter.listRecordsByIds(validIds, 'full')
    return Array.isArray(records) ? records : []
  } catch {
    return []
  }
}

/**
 * V2 报告数据装配（①结论 + ②原话 + ⑤证据面板，第二步形态）——③机制章、④建议章后续步骤扩展。
 * Wave3 ②：keywordsMode=true → collectVoiceEvidence 走 keywords 匹配（全量版检索词
 * 扫全量，OR 语义 + 产品域硬约束）；与 explicitRecordIds 指派集形态互斥。
 * @param {{
 *   adapter?: object,
 *   topic: object,
 *   records?: object[],
 *   period?: object | null,
 *   periodLabel?: string,
 *   actionItems?: object[],
 *   explicitRecordIds?: string[],
 *   keywordsMode?: boolean,
 * }} input
 * @returns {Promise<{
 *   version: 2,
 *   topic: object,
 *   periodLabel: string,
 *   voice: ReturnType<typeof collectVoiceEvidence>,
 *   corpus: 'full' | 'list',
 *   fullRecordCount: number,
 *   conclusion: ReturnType<typeof buildConclusionData>,
 *   cause: ReturnType<typeof import('./cause.js').buildCauseData>,
 *   evidencePanel: object,
 * }>}
 */
export async function generateTopicReportV2(input) {
  const topic = input.topic
  const periodLabel = input.periodLabel || '近6个月'

  // 12-05 重设计接线：LLM 聚题卡带 explicitRecordIds 时按 id 直取——不走
  // recordMatchesTopic 关键词重匹配（重匹配会按规则键重新圈记录，把「语义聚题」
  // 的指派结果打回运营分类形态，契合度问题从后门回来）。id 交集外的记录忽略。
  const explicitIds = Array.isArray(input.explicitRecordIds)
    ? new Set(input.explicitRecordIds.map(String).filter(Boolean))
    : null
  const allRecords = Array.isArray(input.records) ? input.records : []
  const records = explicitIds
    ? allRecords.filter((row) => explicitIds.has(String((/** @type {any} */ (row))?.id || '')))
    : allRecords

  let voice = collectVoiceEvidence({
    topic,
    records,
    period: input.period,
    // Wave0 双重过滤修复：指派集形态跳过关键词重匹配（matched=records 直取）
    skipTopicMatch: Boolean(explicitIds),
    // Wave3 ②：全量版 keywords 匹配（keywordsMode 与指派集互斥——指派集优先）
    keywordsMode: !explicitIds && Boolean(input.keywordsMode),
  })

  // matched 子集二次拉 full 语料（保护三则内静默降级）——explicitRecordIds 形态下
  // matched 即指派集，reMatched 过滤跳过（同上：不打回关键词匹配）
  /** @type {'full' | 'list'} */
  let corpus = 'list'
  let fullRecordCount = 0
  const fullRecords = await loadFullRecordsForEvidence(input.adapter, voice.matchedRecordIds)
  if (fullRecords.length) {
    // full 投影重建引语与月计数——匹配判据不变（同一批 id），语料升级零匹配漂移
    const reMatched = explicitIds
      ? fullRecords
      : fullRecords.filter((record) => recordMatchesTopic(record, topic))
    if (reMatched.length) {
      voice = collectVoiceEvidence({
        topic,
        records: reMatched,
        period: input.period,
        // Wave0 第二调用点：full 语料重建同样跳过指派集的二次过滤
        skipTopicMatch: Boolean(explicitIds),
        // Wave3 ②：full 重建同款 keywords 匹配态保持
        keywordsMode: !explicitIds && Boolean(input.keywordsMode),
      })
      corpus = 'full'
      fullRecordCount = reMatched.length
    }
  }

  const conclusion = buildConclusionData({
    topic,
    voice,
    records,
    period: input.period,
    actionItems: Array.isArray(input.actionItems) ? input.actionItems : [],
  })
  const cause = buildCauseData({ voice, records })
  return {
    version: 2,
    topic,
    periodLabel,
    voice,
    corpus,
    fullRecordCount,
    conclusion,
    cause,
    evidencePanel: buildEvidencePanelData({ voice, conclusion }),
  }
}
