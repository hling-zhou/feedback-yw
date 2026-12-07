/**
 * 用后即评「已溯源客户」关联索引（12-06 拍板①：推荐专题的用后即评样本缩小到
 * 省代表回访 / 产品部溯源已覆盖的客户）。
 *
 * 数据源两实体（独立于 records 表，不在用后即评 channel 里）：
 * - 省代表回访：meta post_use_visit_records_v1（visitRecords.js 单源读取）；
 * - 产品部溯源：服务端 post_use_jira_items 表（前端经 /api/post-use/jira 列表接口，
 *   服务端生成链直读仓储）。
 *
 * 索引形态（两段匹配，与 customerIdentity.js 同键空间）：
 * - codeKeys：归一 customerCode 集合（精确匹配，任何渠道记录有同 code 即命中）；
 * - nameProductPairs：无 code 的溯源行按「归一 name + 归一 product」联合键——
 *   记录侧必须 name+product 双命中才关联（12-06 拍板：无 code 时 name+product 联合匹配，
 *   防止同名客户跨产品误关联）。
 *
 * 口径边界（诚实标注）：
 * - 关联是「回溯性」的——未排上回访/溯源的新低分反馈不会进推荐，
 *   发现新问题能力相应下降（12-06 方案已向用户披露并拍板）；
 * - 推荐样本量从 5.2 万级收缩到几千级，口径卡差值会显著变大（预期内）。
 */
import { customerIdentityKey, normalizeIdentityText } from './customerIdentity.js'
import { FEEDBACK_REASON_PLACEHOLDERS } from '../postUseRating/reasonTaxonomy.js'

/**
 * @typedef {Object} TracedCustomerSourceRow
 * @property {string} [customerName]
 * @property {string} [customerCode]
 * @property {string} [productName]
 */

/**
 * @typedef {Object} TracedCustomerIndex
 * @property {Set<string>} codeKeys 归一 customerCode 集合
 * @property {Set<string>} nameProductKeys 归一「name|product」联合键集合
 */

/** 与 recommendTopics.SKIP_PROBLEM_KEYS 同源的占位值集合（产品名占位过滤单源） */
const SKIP_PRODUCT_NAME_KEYS = new Set(['', '未识别', '未分类', ...FEEDBACK_REASON_PLACEHOLDERS])

function compactText(value) {
  return String(value ?? '').trim()
}

/**
 * 记录产品名读取（与 recommendTopics.recordProductName 同判据：
 * product || productName 双字段口径（11-07 拍板）+ 占位值过滤（12-05 生产实证））。
 * 单独成函数避免循环依赖（recommendTopics → recommendScope → 本模块）。
 * @param {{ product?: string, productName?: string }} record
 * @returns {string}
 */
function recordProductNameForMatch(record) {  const name = compactText(record?.product || record?.productName || '')
  if (SKIP_PRODUCT_NAME_KEYS.has(name)) return ''
  return name
}

function nameProductKey(name, product) {
  const n = normalizeIdentityText(name)
  const p = normalizeIdentityText(product)
  if (!n || !p) return ''
  return `${n}|${p}`
}

/**
 * 从溯源数据行构建已溯源客户索引（纯函数，两数据源共用）。
 * 行无客户标识（name/code 全空）→ 不入索引（无法关联，保守不索引）。
 * @param {TracedCustomerSourceRow[] | null | undefined} rows
 * @returns {TracedCustomerIndex}
 */
export function buildTracedCustomerIndex(rows) {
  const codeKeys = new Set()
  const nameProductKeys = new Set()
  for (const row of rows || []) {
    const code = normalizeIdentityText(row?.customerCode)
    if (code) {
      codeKeys.add(code)
      continue
    }
    const pairKey = nameProductKey(row?.customerName, row?.productName)
    if (pairKey) nameProductKeys.add(pairKey)
  }
  return { codeKeys, nameProductKeys }
}

/**
 * 记录是否命中已溯源客户索引（推荐侧判据，与构建侧同键空间）。
 * code 优先精确匹配；无 code 记录按 name+product 联合键匹配。
 * 产品名读法与推荐卡同源（recordProductName：product || productName 双字段口径，
 * 11-07 拍板）。
 * @param {{ customerCode?: string, customerName?: string, product?: string, productName?: string }} record
 * @param {TracedCustomerIndex | null | undefined} index
 * @returns {boolean}
 */
export function recordMatchesTracedCustomer(record, index) {
  if (!index) return false
  const code = normalizeIdentityText(record?.customerCode)
  if (code && index.codeKeys.has(code)) return true
  if (!code) {
    const pairKey = nameProductKey(record?.customerName, recordProductNameForMatch(record))
    if (pairKey && index.nameProductKeys.has(pairKey)) return true
  }
  return false
}

/**
 * 省代表回访记录 → 溯源行投影（meta 单源读取后投影为最小字段）。
 * 客户名真源优先 groupName（集团名称，visitRecords 12-06 注释），回退 customerName。
 * @param {import('../postUseRating/visitRecords.js').PostUseVisitRecord[] | null | undefined} visits
 * @returns {TracedCustomerSourceRow[]}
 */
export function tracedRowsFromVisits(visits) {
  return (visits || []).map((visit) => ({
    customerName: visit?.groupName || visit?.customerName || '',
    customerCode: visit?.customerCode || '',
    productName: visit?.productName || '',
  }))
}

/**
 * 产品部溯源 jira item → 溯源行投影。
 * @param {{ customerName?: string, customerCode?: string, productName?: string }[] | null | undefined} items
 * @returns {TracedCustomerSourceRow[]}
 */
export function tracedRowsFromJiraItems(items) {
  return (items || []).map((item) => ({
    customerName: item?.customerName || '',
    customerCode: item?.customerCode || '',
    productName: item?.productName || '',
  }))
}

/**
 * 服务端「已溯源客户」索引构建（12-07 Wave0 T2.1 从 topicRecommendScheduler
 * 单源化迁出——推荐链与报告链共用，防两链判据分叉）：
 * - 省代表回访：meta post_use_visit_records_v1（loadVisitRecords 单源 normalize）；
 * - 产品部溯源：post_use_jira_items 全量（仓储 list limit:0 = 不分页）。
 * 任一数据源读取失败不阻断——该源贡献的键缺失会如实收缩样本（口径一致性优先，
 * 与 keepRecordForTopicRecommend「未建索引即剔除」同一防线）。
 * @param {{ getMeta: (k: string) => unknown, listJiraItems?: () => { items: object[] } | Promise<{ items: object[] }> }} sources
 * @returns {Promise<TracedCustomerIndex>}
 */
export async function buildServerTracedCustomerIndex(sources) {
  const rows = []
  const { loadVisitRecords } = await import('../postUseRating/visitRecords.js')
  try {
    const visits = await loadVisitRecords({
      getMeta: (key) => Promise.resolve(sources.getMeta(key)),
      putMeta: () => Promise.resolve(),
    })
    rows.push(...tracedRowsFromVisits(visits))
  } catch (err) {
    console.error('[traced-index] 回访记录读取失败（该源不入索引）:', err?.message || err)
  }
  try {
    const repo = await sources.listJiraItems()
    rows.push(...tracedRowsFromJiraItems(repo?.items))
  } catch (err) {
    console.error('[traced-index] 溯源清单读取失败（该源不入索引）:', err?.message || err)
  }
  return buildTracedCustomerIndex(rows)
}

/**
 * 前端「已溯源客户」索引构建（12-07 Wave0 T2.1，浏览器链）：
 * 省代表回访走 adapter.getMeta（同源 meta），产品部溯源走 HTTP listAllPostUseJiraItems。
 * 任一源失败不阻断——如实收缩（与服务端单源函数同一防线语义）。
 * @param {{ getMeta: (k: string) => Promise<unknown> }} adapter
 * @returns {Promise<TracedCustomerIndex>}
 */
export async function buildBrowserTracedCustomerIndex(adapter) {
  return buildServerTracedCustomerIndex({
    getMeta: (key) => adapter.getMeta(key),
    listJiraItems: async () => {
      const { listAllPostUseJiraItems } = await import('../postUseJiraClient.js')
      const items = await listAllPostUseJiraItems()
      return { items }
    },
  })
}
