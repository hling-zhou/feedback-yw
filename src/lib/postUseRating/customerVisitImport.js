/**
 * 省代表回访 Excel 导入：解析、按四步查找更新回访记录（2026-12-19 设计 §3.8）。
 * 导入只回写省代表填写的回访结果，不改来源信息；挂接用后即评明细已挪到预导入接口（D22）。
 */
import { normalizePostUseActionIds } from '../../domain/postUseActions.js'
import {
  loadVisitRecords,
  saveVisitRecords,
  upsertVisitRecord,
} from './visitRecords.js'

/** 省代表回访导入支持的 6 项内部结论 */
export const INTERNAL_CONCLUSIONS = [
  '无需优改（客户误操作/无实际不满/账户异常/极小概率场景）',
  '综合评估后暂不处理',
  '受限于移动云统一规则无法支持',
  '需求接纳（依赖集团排期）',
  '无需优化（其他产品问题）',
  '待客户反馈',
]

/**
 * @param {string | null | undefined} ratingText e.g. "1分*1"
 * @returns {number}
 */
export function parseRatingScoreFromText(ratingText) {
  const s = String(ratingText ?? '').trim()
  if (!s) return NaN
  const m = s.match(/(\d+(?:\.\d+)?)\s*分/)
  if (m) {
    const n = Number(m[1])
    return Number.isFinite(n) ? n : NaN
  }
  const n = Number(s)
  return Number.isFinite(n) ? n : NaN
}

function hashVisitKey(parts) {
  const key = parts.map((item) => String(item ?? '').trim()).join('\0')
  let h = 2166136261
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `visit-${(h >>> 0).toString(16)}`
}

/**
 * 稳定 id：数据月份 + 产品 + 客户（+ sourceItemKey）。
 * 2026-12-19 设计 D21：预导入新产生的记录带上第 4 项 sourceItemKey（对应的清单条目键），
 * 同客户同产品同月的两条记录（官网条目 / 投诉回访条目）id 因此不同。
 * 不传 sourceItemKey 时结果与旧算法（三项）完全一致——落地前已存在的记录 id 不改写；
 * 导入回访结果时新增的记录（来源信息为空，设计 §3.8 D19.5）也按三项生成。
 * @param {string} visitMonth
 * @param {string} productName
 * @param {string} customerKey
 * @param {string} [sourceItemKey]
 */
export function stableVisitRecordId(visitMonth, productName, customerKey, sourceItemKey) {
  const source = String(sourceItemKey ?? '').trim()
  return source
    ? hashVisitKey([visitMonth, productName, customerKey, source])
    : hashVisitKey([visitMonth, productName, customerKey])
}

/**
 * @param {Record<string, unknown>} mappedRow applyColumnMap 后的标准字段行
 */
export function normalizeCustomerVisitRow(mappedRow) {
  const row = mappedRow || {}
  const visitMonth = String(row.visitMonth ?? row['数据月份'] ?? '').trim()
  const productName = String(row.productName ?? row.productSpec ?? row['产品名称'] ?? '').trim()
  const customerName = String(row.customerName ?? row['客户名称'] ?? '').trim()
  const customerCode = String(row.customerCode ?? row['客户编码'] ?? '').trim()
  const userFeedbackText = String(row.userFeedbackText ?? row['用户反馈原文'] ?? row['客户反馈'] ?? '').trim()
  const assigneeName = String(row.assigneeName ?? row['经办人'] ?? '').trim()
  const groupName = String(row.groupName ?? row['集团名称'] ?? '').trim()
  const loginAccountName = String(row.loginAccountName ?? row['登录账号名称'] ?? '').trim()
  const originalTicketId = String(row.originalTicketId ?? row['原工单编号'] ?? row['相应投诉工单'] ?? '').trim()
  const scoreSource = String(row.scoreSource ?? row['评分来源'] ?? '').trim()
  const ratingText = ''
  const userInfo = String(
    row.userInfo
    ?? row['用户信息']
    ?? [customerName, customerCode].filter(Boolean).join(' / '),
  ).trim()
  const userInfoDetail = String(row.userInfoDetail ?? userInfo).trim()
  const visitResult = String(row.visitResult ?? row['回访结果'] ?? '').trim()
  const visitFeedbackDetail = visitResult
  const internalConclusion = String(row.internalConclusion ?? row['内部评估'] ?? '').trim()
  const internalEvaluationDetail = internalConclusion
  const remark = String(row.remark ?? row['备注'] ?? '').trim()
  const feedbackSummary = String(row.feedbackSummary ?? visitResult).trim()
  const jiraId = ''
  const ratingRecordId = ''
  const ratingScore = parseRatingScoreFromText(ratingText)

  return {
    visitMonth,
    productName,
    customerName,
    customerCode,
    groupName,
    loginAccountName,
    originalTicketId,
    feedbackSummary,
    userFeedbackText,
    assigneeName,
    scoreSource,
    ratingText,
    userInfo,
    userInfoDetail,
    visitResult,
    visitFeedbackDetail,
    internalConclusion,
    internalEvaluationDetail,
    remark,
    jiraId,
    ratingRecordId,
    ratingScore: Number.isFinite(ratingScore) ? ratingScore : undefined,
  }
}

/**
 * 客户身份键（编码优先，回退名称/用户信息）。2026-11-10 起导出：服务端预导入路由
 *（清单导出/发送成功 → 回访 tab）用它拼与导入链一致的 stableVisitRecordId 身份。
 * @param {{ customerCode?: unknown, customerName?: unknown, userInfo?: unknown }} visit
 * @returns {string}
 */
export function buildCustomerKey(visit) {
  return [visit.customerCode, visit.customerName, visit.userInfo]
    .map((item) => String(item || '').trim())
    .find(Boolean) || ''
}

/**
 * 官网条目的清单条目键（导入查找第 1 步用，2026-12-19 设计 §3.8）。
 * 格式与 callbackRecommendations.questionnaireCallbackItemKey 同构：
 * `q:` + 客户段（编码优先，回退名称，再回退「匿名客户」）+ `:` + 产品名称 + `:` + 月份。
 * 注意客户段不带 `code:` / `name:` 前缀——那是 normalizeCustomerKey 的形态，只用于内部分组键，不进 itemKey。
 * 条目按月分行后（D27）月份段恒为单月，这里直接用 Excel 行的数据月份。
 * 两个函数必须保持一致——customerVisitImport.test.js 有同构用例锁定。
 * @param {{ customerCode?: unknown, customerName?: unknown, productName?: unknown, visitMonth?: unknown }} visit
 * @returns {string}
 */
export function buildQuestionnaireSourceItemKey(visit) {
  const code = String(visit.customerCode || '').trim()
  const name = String(visit.customerName || '').trim() || '匿名客户'
  return `q:${code || name}:${String(visit.productName || '').trim()}:${String(visit.visitMonth || '').trim()}`
}

/**
 * 身份键：月份 + 产品 + 客户（编码优先）。四步查找的第 2、3 步按它缩小范围。
 * @param {import('./visitRecords.js').PostUseVisitRecord} record
 * @returns {string}
 */
function identityOf(record) {
  return [
    record.importMonth || record.visitMonth || '',
    record.productName || '',
    buildCustomerKey(record),
  ].join('\0')
}

/**
 * 导入查找（2026-12-19 设计 §3.8 四步）。返回找到的已有记录，四步都不中返回 null（由调用方新增）。
 *   1. 按 sourceItemKey 找：Excel 行带「相应投诉工单」用 `c:工单号`，否则用 `q:` 键
 *   2. 第 1 步没找到、且行带工单号：在身份相同的记录里按 originalTicketId 找
 *      （落地前预导入的旧记录没有 sourceItemKey）
 *   3. 第 2 步没找到、且行不带工单号：按身份找，先新后旧——先 sourceItemKey 以 `q:` 开头的记录，
 *      没有再找 sourceItemKey 为空的记录
 *   4. 都没有 → 新增（来源信息为空，D19.5）
 * 不带工单号的行（官网 + 短信合并条目）：发送省代表回访时，勾选的官网行与短信行已按
 * 「客户 × 产品 × 月份」合并成一条，身份固定为 q: 键（callbackFollowupTables.mergeFollowupEntries，
 * 2026-12-20 设计 D7）——只勾选短信行时产生的也是 q: 键记录。因此省代表回填的每一行都能由
 * 第 1 步（或第 3 步）命中合并后的那条记录，与官网/短信无关，导出表不需要区分渠道的列。
 * 第 1、3 步不认 s: 键：若库内存在 s: 键的回访记录（发送链路不会产生，只有历史数据或其他
 * 写入路径才可能有），这类记录不会被导入更新，同身份的 q: 记录会被更新。
 * @param {import('./visitRecords.js').PostUseVisitRecord[]} existing 库内全部回访记录
 * @param {{ originalTicketId?: unknown, customerCode?: unknown, customerName?: unknown, productName?: unknown }} visit
 *   导入行（或 dry-run 产出的记录）——本函数只读这四个字段，取值时都做 String(x || '') 兜底
 * @param {string} month 月份（importMonth 优先，回退 visitMonth）
 * @returns {import('./visitRecords.js').PostUseVisitRecord | null}
 */
export function findExistingVisitRecord(existing, visit, month) {
  const ticket = String(visit.originalTicketId || '').trim()
  const sourceItemKey = ticket
    ? `c:${ticket}`
    : buildQuestionnaireSourceItemKey({ ...visit, visitMonth: month })
  const byKey = existing.find((record) => String(record.sourceItemKey || '').trim() === sourceItemKey)
  if (byKey) return byKey

  const identity = [month, visit.productName, buildCustomerKey(visit)].join('\0')
  const sameIdentity = existing.filter((record) => identityOf(record) === identity)
  if (ticket) {
    return sameIdentity.find((record) => String(record.originalTicketId || '').trim() === ticket) || null
  }

  // 不带工单号的行只更新不带工单号的记录：投诉回访条目（带 originalTicketId）只能由带工单号的行更新
  const withoutTicket = sameIdentity.filter((record) => !String(record.originalTicketId || '').trim())
  const newest = withoutTicket.find((record) => String(record.sourceItemKey || '').trim().startsWith('q:'))
  if (newest) return newest
  return withoutTicket.find((record) => !String(record.sourceItemKey || '').trim()) || null
}

/**
 * 只做解析与必填校验，不查库。每行产出一条待写入的回访记录（id 由 execute 阶段按查找结果决定）。
 * unmatched 只剩「必填缺失」一种原因（2026-12-19 设计 §3.8：导入不再要求匹配到明细）。
 * @param {{
 *   rows: Record<string, unknown>[]
 *   importBatchId?: string
 *   importMonth?: string
 * }} input
 */
export function runCustomerVisitImportDryRun({ rows, importBatchId, importMonth }) {
  const importedAt = new Date().toISOString()
  /** @type {import('./visitRecords.js').PostUseVisitRecord[]} */
  const visitRecords = []
  /** @type {Array<{ rowIndex: number; reason: string, visit: ReturnType<typeof normalizeCustomerVisitRow> }>} */
  const unmatched = []
  /** @type {Array<{ rowIndex: number; message: string }>} */
  const warnings = []
  let detailedFieldMissingCount = 0
  let detailedFieldCompleteCount = 0

  ;(rows || []).forEach((raw, i) => {
    const rowIndex = i + 1
    const visit = normalizeCustomerVisitRow(raw)
    // 2026-11-09 必填口径（用户拍板）：数据月份、产品名称、客户名称或客户编码、回访结果；
    // 客户编码、登录账号名称、相应投诉工单、内部评估、经办人等其余列允许为空。
    if (!visit.visitMonth || !visit.productName || (!visit.customerName && !visit.customerCode) || !visit.visitResult) {
      unmatched.push({ rowIndex, reason: '缺少数据月份/产品名称/客户名称或客户编码/回访结果', visit })
      return
    }

    const month = importMonth || visit.visitMonth
    const visitMeta = {
      id: '',
      visitMonth: visit.visitMonth,
      importMonth: month,
      productName: visit.productName,
      customerName: visit.customerName,
      customerCode: visit.customerCode,
      groupName: visit.groupName,
      loginAccountName: visit.loginAccountName,
      originalTicketId: visit.originalTicketId,
      feedbackSummary: visit.feedbackSummary,
      userFeedbackText: visit.userFeedbackText,
      assigneeName: visit.assigneeName || '',
      scoreSource: visit.scoreSource,
      ratingText: visit.ratingText,
      userInfo: visit.userInfo,
      userInfoDetail: visit.userInfoDetail || visit.userInfo,
      visitResult: visit.visitResult,
      visitFeedbackDetail: visit.visitFeedbackDetail || visit.visitResult,
      internalConclusion: visit.internalConclusion,
      internalEvaluationDetail: visit.internalEvaluationDetail || visit.internalConclusion,
      // 2026-11-09 用户拍板：导入时内部评估列有值 → 评估状态直接为已评估（派生三态读 evaluationSubmitted）
      evaluationSubmitted: Boolean(visit.internalEvaluationDetail || visit.internalConclusion),
      remark: visit.remark,
      jiraId: visit.jiraId || '',
      updatedAt: importedAt,
    }
    visitRecords.push(visitMeta)

    // 2026-11-09 口径对齐：完整=四项必填齐（数据月份/产品名称/客户名称或编码/回访结果）；
    // 客户编码、内部评估、经办人等按用户拍板为可选列，不再计入"缺失"
    const hasDetailedFields = Boolean(
      visit.visitMonth &&
      visit.productName &&
      (visit.customerName || visit.customerCode) &&
      (visit.visitFeedbackDetail || visit.visitResult),
    )
    if (hasDetailedFields) {
      detailedFieldCompleteCount += 1
    } else {
      detailedFieldMissingCount += 1
    }
  })

  return {
    visitRecords,
    unmatched,
    warnings,
    visitMetaCount: visitRecords.length,
    detailedFieldMissingCount,
    detailedFieldCompleteCount,
  }
}

/**
 * 来源字段：发送省代表回访时写入，导入回访结果时保留原值（2026-12-19 设计 §3.8 D19.2、D19.3）。
 * Excel 的「客户反馈」「评分来源」两列不读——更新已有记录时即使表里填了值也不覆盖。
 */
const SOURCE_FIELDS_PRESERVED_ON_UPDATE = ['sourceItemKey', 'sourceRecordIds', 'userFeedbackText', 'scoreSource']

/**
 * 导入回访结果：四步查找已有记录并更新；找不到的行新增（来源信息为空）。
 * 只写回访记录本身，不挂接用后即评明细（挂接已在预导入接口写入省代表回访记录时做，D22）。
 * @param {{
 *   adapter: { getMeta: (k: string) => Promise<unknown>; putMeta: (k: string, v: unknown) => Promise<void> }
 *   rows: Record<string, unknown>[]
 *   importBatchId?: string
 *   importMonth?: string
 * }} input
 */
export async function executeCustomerVisitImport({ adapter, rows, importBatchId, importMonth }) {
  const dry = runCustomerVisitImportDryRun({ rows, importBatchId, importMonth })

  let visits = await loadVisitRecords(adapter)
  // 查找只在导入前的快照上做：同一次导入内的行互相看不见（设计 §3.8「现状如此」），
  // 否则第 1 行新增后会被第 2 行查到而并成一条。
  const existingBefore = visits
  /** 同一次导入内已占用的新增 id（同身份多行同时新增时按次序区分） @type {Map<string, number>} */
  const addedIdCounts = new Map()

  for (const item of dry.visitRecords) {
    const previous = findExistingVisitRecord(existingBefore, item, item.importMonth)
    if (previous) {
      item.id = previous.id
      // 来源字段保留原值，不被 Excel 覆盖
      for (const field of SOURCE_FIELDS_PRESERVED_ON_UPDATE) {
        item[field] = previous[field]
      }
      const manual = new Set(
        Array.isArray(previous.manualEditedFields) ? previous.manualEditedFields : [],
      )
      // 人工编辑的域：库值优先（空值也是人工编辑结果）。
      if (manual.has('internalEvaluation')) {
        item.internalEvaluationDetail = String(previous.internalEvaluationDetail ?? previous.internalConclusion ?? '')
        item.internalConclusion = String(previous.internalConclusion ?? previous.internalEvaluationDetail ?? '')
        item.evaluationSubmitted = Boolean(previous.evaluationSubmitted)
      }
      if (manual.has('assigneeName')) item.assigneeName = String(previous.assigneeName || '')
      if (manual.has('remark')) item.remark = String(previous.remark || '')
      // 2026-11-19 优化建议（自动生成）重导保留（DESIGN-用后即评抽屉优化建议 §8）：
      // 优化三字段只由生成链路写入（导入表即使带列也不回写，§7），重导按模板列重建
      // 对象时若不显式保留会把已生成建议静默清掉——对 actionIds 保留先例。
      if (previous.optimizationProduct || previous.optimizationService) {
        item.optimizationProduct = String(previous.optimizationProduct || '')
        item.optimizationService = String(previous.optimizationService || '')
        item.optimizationSource = /** @type {any} */ (String(previous.optimizationSource || ''))
      }
      // 关联举措只在线上维护；多条、旧单条、人工清空都须在重导后保留。
      const actionIds = normalizePostUseActionIds(previous.actionIds, previous.actionId)
      item.actionIds = actionIds
      item.actionId = actionIds[0] || ''
      if (actionIds.length || manual.has('actionId') || manual.has('actionIds')) {
        manual.add('actionIds')
        manual.add('actionId')
      }
      if (manual.size) item.manualEditedFields = [...manual]
      if (previous.fieldEditMeta && typeof previous.fieldEditMeta === 'object') {
        item.fieldEditMeta = Object.fromEntries(
          Object.entries(previous.fieldEditMeta).filter(([field]) => manual.has(field)),
        )
        if (!item.fieldEditMeta.actionIds && item.fieldEditMeta.actionId) {
          item.fieldEditMeta.actionIds = item.fieldEditMeta.actionId
        }
      }
      // 预导入态标记随记录保留（dispatchPreloadedAt 是发送时写入的来源信息的一部分）
      if (previous.dispatchPreloadedAt) item.dispatchPreloadedAt = previous.dispatchPreloadedAt
    } else {
      // 新增记录的来源信息为空（D19.5）：不取 Excel 的「评分来源」；客户反馈取 Excel 的值
      item.sourceItemKey = ''
      item.sourceRecordIds = []
      item.scoreSource = ''
      // id 按 §3.6 三项算法生成，与落地前的记录同一算法；同一次导入内同身份多行同时新增时按次序区分
      const baseId = stableVisitRecordId(item.importMonth, item.productName, buildCustomerKey(item))
      const occurrence = addedIdCounts.get(baseId) || 0
      addedIdCounts.set(baseId, occurrence + 1)
      item.id = occurrence ? `${baseId}-${occurrence + 1}` : baseId
    }
    visits = upsertVisitRecord(visits, item)
  }
  await saveVisitRecords(adapter, visits)

  return dry
}
