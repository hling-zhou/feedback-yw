/**
 * V2 ③机制章数据装配（第三步）。
 *
 * 分工铁律（12-05 拍板）：数字与统计规则层可复算；LLM 只做「机制假说」
 * 的定题、翻译、分组——③章规则层素材为 LLM 缺席时的「线索直列」兜底，
 * 也是 LLM 深读的输入。
 *
 * ③章素材三块：
 * - rootCauseLeads：根因线索直列（normalize 口径①占位剥离，口径②问题键 V2）
 * - hypotheses 规则底稿：维度交叉聚合出的候选机制（供 LLM 排序/丰富/否证）
 * - supportMatrix：假说 ↔ 佐证引语 id 矩阵（LLM 输出锚定的白名单底座）
 */
import { recordProblemKey } from './collectEvidence.js'
import { compactTextV2 } from './normalize.js'

/**
 * 规则假说底稿：从 matched 记录交叉聚合候选机制（非结论，供深读与降级直列）。
 * 每条假说锚定佐证记录 id——LLM 只能重排/改写，不能增删假说本身。
 * @param {any[]} matched
 * @param {any} voice
 */
export function buildRuleHypotheses(matched, voice) {
  const byProblem = new Map()
  const byScene = new Map()
  const byJourney = new Map()
  const quoteIdsOfProblem = new Map()

  for (const record of matched || []) {
    const rid = String(record?.id || '')
    if (!rid) continue
    const problem = recordProblemKey(record)
    const scene = compactTextV2(record?.requestScene)
    const journey = compactTextV2(record?.journeyL2 || record?.journeyL1)
    if (problem) {
      const row = byProblem.get(problem) || { key: problem, count: 0, recordIds: [] }
      row.count += 1
      row.recordIds.push(rid)
      byProblem.set(problem, row)
    }
    if (scene) {
      const row = byScene.get(scene) || { key: scene, count: 0, recordIds: [] }
      row.count += 1
      row.recordIds.push(rid)
      byScene.set(scene, row)
    }
    if (journey) {
      const row = byJourney.get(journey) || { key: journey, count: 0, recordIds: [] }
      row.count += 1
      row.recordIds.push(rid)
      byJourney.set(journey, row)
    }
    if (problem && voice?.quotes?.length) {
      const ids = quoteIdsOfProblem.get(problem) || new Set()
      for (const quote of voice.quotes) {
        if (String(quote.recordId) === rid) ids.add(String(quote.id))
      }
      quoteIdsOfProblem.set(problem, ids)
    }
  }

  const problems = [...byProblem.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'zh-CN'))
  const scenes = [...byScene.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'zh-CN'))
  const journeys = [...byJourney.values()].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, 'zh-CN'))

  // 规则假说 = problem 维度 top 3，each 附交叉佐证（scene/journey 分布）
  const hypotheses = problems.slice(0, 3).map((row, index) => {
    const sceneCounts = {}
    const journeyCounts = {}
    for (const rid of row.recordIds) {
      const record = (matched || []).find((item) => String(item?.id) === rid)
      if (!record) continue
      const scene = compactTextV2(record.requestScene)
      const journey = compactTextV2(record.journeyL2 || record.journeyL1)
      if (scene) sceneCounts[scene] = (sceneCounts[scene] || 0) + 1
      if (journey) journeyCounts[journey] = (journeyCounts[journey] || 0) + 1
    }
    return {
      id: `hyp-${index + 1}`,
      key: row.key,
      count: row.count,
      statement: `${row.key} 相关记录 ${row.count} 条`,
      supportRecordIds: [...new Set(row.recordIds)],
      quoteIds: [...(quoteIdsOfProblem.get(row.key) || [])].slice(0, 4),
      sceneCounts,
      journeyCounts,
    }
  })

  return {
    hypotheses,
    problemRows: problems,
    sceneRows: scenes,
    journeyRows: journeys,
  }
}

/**
 * ③章数据装配主入口。
 * @param {{ voice: any, records: any[] }} input
 */
export function buildCauseData({ voice, records }) {
  const matched = (records || []).filter((record) => voice.matchedRecordIds.includes(String(record.id || '')))
  const rule = buildRuleHypotheses(matched, voice)
  return {
    // LLM 深读产物（第三步 llmDeepRead 落装后回填）；未深读时如实为 null
    llm: null,
    rootCauseLeads: voice.rootCauseLeads || [],
    hypotheses: rule.hypotheses,
    problemRows: rule.problemRows,
    sceneRows: rule.sceneRows,
    journeyRows: rule.journeyRows,
  }
}
