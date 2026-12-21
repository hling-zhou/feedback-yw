/** @typedef {import('./types.js').FeedbackRecord} FeedbackRecord */

/**
 * 「影响产品」聚合单源（12-14 需求2）：页面 ImpactedProductsCell 与导出行构造共用一份实现，
 * 禁止两端各写一份（判定漂移先例防缺陷规则 §3）。
 */

/**
 * 从 FeedbackRecord 解析展示产品名（11-07 双读纪律：payload product 优先，导入原始列回退）。
 * 与 observationRepository / generalizationRepository 等先例同判据，禁单读 productName。
 * @param {FeedbackRecord | undefined} record
 * @returns {string}
 */
export function recordProductDisplayName(record) {
  return String(record?.product ?? record?.productName ?? '').trim()
}

/**
 * 「产品名 → 条数」有序聚合（条数降序，同条数按名排序）。
 * @param {{ name: string; count: number }[]} entries
 * @returns {{ name: string; count: number }[]}
 */
function sortedEntries(entries) {
  return entries.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

/**
 * 把工单记录集合折算为「产品名 → 条数」有序聚合。
 * @param {FeedbackRecord[]} records
 * @returns {{ name: string; count: number }[]}
 */
export function buildImpactedProductsFromRecords(records) {
  /** @type {Map<string, number>} */
  const byProduct = new Map()
  for (const record of records || []) {
    const name = recordProductDisplayName(record)
    if (!name) continue
    byProduct.set(name, (byProduct.get(name) || 0) + 1)
  }
  return sortedEntries([...byProduct.entries()].map(([name, count]) => ({ name, count })))
}

/**
 * post_use 溯源/回访条目解产品名（与列表「关联反馈」气泡里的回访/溯源条目「产品：」行同判据）。
 * @param {{ product?: string; productName?: string }[]} items
 * @returns {{ name: string; count: number }[]}
 */
export function buildImpactedProductsFromPostUseItems(items) {
  /** @type {Map<string, number>} */
  const byProduct = new Map()
  for (const item of items || []) {
    const name = String(item?.product ?? item?.productName ?? '').trim()
    if (!name) continue
    byProduct.set(name, (byProduct.get(name) || 0) + 1)
  }
  return sortedEntries([...byProduct.entries()].map(([name, count]) => ({ name, count })))
}

/**
 * 导出/展示共用格式化：产品名英文逗号直显（12-14 拍板#5）。
 * @param {{ name: string; count: number }[]} products
 * @returns {string}
 */
export function formatImpactedProductsInline(products) {
  return (products || []).map((p) => p.name).join(', ')
}

/**
 * 合并两组「产品名 → 条数」聚合同名相加（12-21 跨档关联同步：工单/留观档举措的
 * 影响产品 = 工单产品 + 回访/溯源产品）。排序口径与两个构建函数一致。
 * @param {{ name: string; count: number }[]} a
 * @param {{ name: string; count: number }[]} b
 * @returns {{ name: string; count: number }[]}
 */
export function mergeImpactedProducts(a, b) {
  /** @type {Map<string, number>} */
  const byProduct = new Map()
  for (const entry of [...(a || []), ...(b || [])]) {
    const name = String(entry?.name ?? '').trim()
    if (!name) continue
    byProduct.set(name, (byProduct.get(name) || 0) + (Number(entry.count) || 0))
  }
  return sortedEntries([...byProduct.entries()].map(([name, count]) => ({ name, count })))
}
