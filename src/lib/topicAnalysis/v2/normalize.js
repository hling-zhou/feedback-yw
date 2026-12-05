/**
 * 新版专题报告（V2）数据口径层——七项口径一步到位（12-05 拍板：不继承旧口径）
 *
 * 判据全部来自 12-05 上午真库实证（工作日志 11:20-11:40）：
 * ① rootCause/rootCauseReview 占位家族 1581+152 条——「工单未定位到…」前缀剥离，
 *    残留「仅记录…」整句丢、「但涉及…」保留机制线索；
 * ② journeyL1 不冒充问题类型（recordProblemKey 回退链三段后如实为空）；
 * ③ 痛点 token 滤产品名词（产品名连续汉字段命中即滤）；
 * ④ 章头不产出复读句（本层不产文案，由消费方保证）；
 * ⑤ 对比用「占同产品全部记录 N%」占比，不用倍数；
 * ⑥ 导入尖峰月打标披露（单月 ≥ 其余月均值 10 倍且占窗 ≥40%）；
 * ⑦ 标题同词折叠（object/issue 互为子串 → 单段标签）。
 *
 * 本文件是纯函数层：不拉数据、不调 LLM、不渲染。
 */

/**
 * 紧凑文本（空白归一）。同第一版 compactText 判据，独立声明避免跨文件耦合。
 * @param {unknown} value
 * @returns {string}
 */
export function compactTextV2(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

/** 占位根因词表（12-05 真库实证漏网形态全收） */
const SKIP_CAUSE_RE = /待分析|未识别|无法识别|自动归档|问题定位中|无\/不涉及|客户未提供信息\/授权|^无$|^—$|^-$/

/**
 * 「工单未定位到…」占位前缀家族（rootCauseReview 1581 条 + rootCause 152 条实锤）。
 * 剥前缀后残留分两种：以「仅记录/仅说明」开头 → 纯占位说明整句丢；
 * 「但涉及…」等机制残留 → 保留（线索价值）。
 */
const ROOT_CAUSE_PLACEHOLDER_RE = /^工单未定位到[^\s，,。；;]*/
const ROOT_CAUSE_RESIDUAL_SKIP_RE = /^仅(记录|说明)/

/**
 * 口径①：根因文本归一——占位前缀剥离 + 占位词过滤。
 * @param {unknown} raw
 * @returns {string} 归一后文本；占位/无内容返回 ''
 */
export function normalizeRootCauseText(raw) {
  const text = compactTextV2(raw)
  if (!text) return ''
  if (ROOT_CAUSE_PLACEHOLDER_RE.test(text)) {
    const residual = text.replace(ROOT_CAUSE_PLACEHOLDER_RE, '').replace(/^[，,。；;\s]+/, '')
    if (!residual || ROOT_CAUSE_RESIDUAL_SKIP_RE.test(residual)) return ''
    return clipPhraseV2(residual, 40)
  }
  return SKIP_CAUSE_RE.test(text) ? '' : clipPhraseV2(text, 40)
}

/**
 * 口径②：记录问题键——journeyL1 不冒充问题类型。
 * 回退链 problemType → feedbackReasonPrimary → feedbackReasonTexts[0] 三段后如实为空。
 * （第一版在此处还有 `|| record.journeyL1`，导致「链条两步同词复读」病句。）
 * @param {any} record
 * @returns {string}
 */
export function recordProblemKeyV2(record) {
  const key = compactTextV2(
    record?.problemType
    || record?.feedbackReasonPrimary
    || (Array.isArray(record?.feedbackReasonTexts) ? record.feedbackReasonTexts[0] : '')
    || '',
  )
  return key || ''
}

/**
 * 口径③：产品名词 token 集——痛点 token 过滤用。
 * 产品名连续汉字段（≥2 字）命中即滤，防「弹性公网」混进痛点片段。
 * @param {any} record
 * @returns {Set<string>}
 */
export function productTokensOfV2(record) {
  const tokens = new Set()
  for (const raw of [record?.product, record?.productName]) {
    const name = compactTextV2(raw)
    if (!name) continue
    for (const seg of name.match(/[\u4e00-\u9fff]{2,}/g) || []) tokens.add(seg)
  }
  return tokens
}

/**
 * 口径③：痛点片段——token 滤产品名 + 句读边界截断（不腰斩成「这个问题很」）。
 * @param {object[]} records
 * @returns {{ name: string, count: number }[]}
 */
export function painFragmentsV2(records) {
  const counts = new Map()
  for (const record of records || []) {
    const text = compactTextV2(record.painPoint || record.problemSummary)
    if (!text || text.length < 4 || SKIP_CAUSE_RE.test(text)) continue
    const short = clipPhraseV2(text, 24)
    if (short) counts.set(short, (counts.get(short) || 0) + 1)
    const productTokens = productTokensOfV2(record)
    for (const token of text.match(/[\u4e00-\u9fff]{4,8}/g) || []) {
      if (productTokens.has(token) || [...productTokens].some((p) => token.includes(p))) continue
      counts.set(token, (counts.get(token) || 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .filter((row) => row.count >= 2 || row.name.length >= 8)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, 6)
}

/**
 * 口径⑤：占同产品占比——「占同产品全部记录 N%」替代倍数口径。
 * 倍数口径两缺陷：0.0 倍归零（基数小时 toFixed(1) 腰斩）+ 基线不公平（同产品其他问题总和）。
 * @param {number} topicCount
 * @param {number} productTotal 同产品全部记录数（含专题）
 * @returns {{ ratioText: string, sparse: boolean }} ratioText 如「12.3%」；基数 <10 返回空串 + sparse 标记
 */
export function productShareRatio(topicCount, productTotal) {
  const total = Number(productTotal) || 0
  if (!total || total < 10) return { ratioText: '', sparse: true }
  const ratio = (Number(topicCount) || 0) / total
  return { ratioText: `${(ratio * 100).toFixed(1)}%`, sparse: false }
}

/** 口径⑥：导入尖峰月判据 */
const SPIKE_RATIO = 10
const SPIKE_WINDOW_SHARE = 0.4

/**
 * 口径⑥：月计数导入尖峰检测——单月 ≥ 其余月均值 10 倍且占窗 ≥40% → importBatchArtifact。
 * 真库实证：08 月 28386 条占窗口 49.6%（pur_2026-08 批 24847 条），环比断崖多为导入节奏非业务变化。
 * @param {Record<string, number>} monthCounts
 * @returns {string | null} 尖峰月（如 '2026-08'），无则 null
 */
export function detectImportSpikeMonth(monthCounts) {
  const entries = Object.entries(monthCounts || {}).filter(([month, count]) => month && count > 0)
  if (entries.length < 2) return null
  let spike = null
  let spikeCount = 0
  const total = entries.reduce((sum, [, count]) => sum + count, 0)
  for (const [month, count] of entries) {
    const others = entries.filter(([m]) => m !== month)
    const othersAvg = others.reduce((sum, [, c]) => sum + c, 0) / others.length
    if (count >= othersAvg * SPIKE_RATIO && count / total >= SPIKE_WINDOW_SHARE) {
      spike = month
      spikeCount = count
    }
  }
  return spikeCount > 0 ? spike : null
}

/**
 * 口径⑦：标题同词折叠——object/issue 互为子串 → 单段标签，不再产出「X在X遇到X」病句。
 * 例：object='退订' context='退订流程' issue='退订' → 标签只保信息量大的单段。
 * @param {{ object?: string, context?: string, issue?: string }} parts
 * @returns {{ label: string, droppedWords: string[] }} label 折叠后标签；droppedWords 被折叠省略的词
 */
export function foldSameWords(parts) {
  const object = compactTextV2(parts?.object)
  const context = compactTextV2(parts?.context)
  const issue = compactTextV2(parts?.issue)
  const droppedWords = []
  let objectOut = object
  let issueOut = issue
  if (object && issue && (object.includes(issue) || issue.includes(object))) {
    // 互为子串只保信息量大（长）的一段；同词时保 object（语义主位）
    const keepObject = object.length > issue.length || (object.length === issue.length)
    const dropped = keepObject ? issue : object
    objectOut = keepObject ? object : ''
    issueOut = keepObject ? '' : issue
    if (dropped && dropped !== (keepObject ? object : issue)) droppedWords.push(dropped)
  }
  let contextOut = context
  if (context && (objectOut || issueOut)) {
    const kept = objectOut || issueOut
    // context 与保留段同词、或互为包含（退订流程 ⊃ 退订）→ 保信息量大者，另一段省略
    if (context === kept) {
      contextOut = ''
      droppedWords.push(context)
    } else if (context.includes(kept)) {
      // context 更长且含保留段（退订流程 含 退订）→ 用 context 替代保留段
      if (objectOut) objectOut = ''
      if (issueOut) issueOut = ''
      contextOut = context
      droppedWords.push(kept)
    } else if (kept.includes(context)) {
      contextOut = ''
      droppedWords.push(context)
    }
  }
  const label = [objectOut, contextOut, issueOut].filter(Boolean).join('·')
  return { label, droppedWords }
}

/**
 * 句读边界截断（11-20 拍板：报告/文案类截断必须句读边界，禁裸 slice 腰斩）。
 * 独立声明不 import 第一版 reportV2Model——v2 数据层保持零跨链依赖。
 * @param {string} text
 * @param {number} limit
 * @returns {string}
 */
export function clipPhraseV2(text, limit) {
  const raw = compactTextV2(text)
  if (!raw || raw.length <= limit) return raw
  const slice = raw.slice(0, limit)
  const boundaries = ['。', '；', '，', '、', '：', '？', '！', '；']
  let cutAt = -1
  for (let i = slice.length - 1; i >= 0; i -= 1) {
    if (boundaries.includes(slice[i])) { cutAt = i; break }
  }
  const out = cutAt > 4 ? slice.slice(0, cutAt) : slice
  return out.replace(/[，,、；;：:？?！!。.\s]+$/, '')
}
