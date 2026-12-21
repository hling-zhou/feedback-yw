import { useEffect, useMemo, useState } from 'react'
import { Popover, Typography } from 'antd'
import { fetchFeedbackRecordsByTicketIds } from '../../lib/linkedTicketBackfill.js'
import { getApiStorageAdapter } from '../../storage/apiStorageAdapter.js'
import { mergeImpactedProducts } from '../../lib/impactedProducts.js'

/** @typedef {import('../../lib/types.js').FeedbackRecord} FeedbackRecord */
/** @typedef {import('../../domain/actionItem.js').ActionItem} ActionItem */

/**
 * 从 FeedbackRecord 解析展示产品名（11-07 双读纪律：payload product 优先，导入原始列回退）。
 * 与 observationRepository / generalizationRepository 等先例同判据，禁单读 productName。
 * @param {FeedbackRecord | undefined} record
 * @returns {string}
 */
function recordProductDisplayName(record) {
  return String(record?.product ?? record?.productName ?? '').trim()
}

/**
 * 把工单记录集合折算为「产品名 → 条数」有序聚合（导出供渲染测试断言：气泡内容与内联文本同源）。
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
  return [...byProduct.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

/**
 * post_use 溯源/回访条目解产品名（与回访/溯源气泡「产品：」行同判据；
 * 导出供渲染测试与导出行构造复用）。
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
  return [...byProduct.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

/**
 * 「影响产品」单元格（12-14 需求2）：关联反馈实际覆盖的产品去重集合。
 *
 * 口径（修正①）：ticket/observation 档工单集合 = 宿主传入的 resolveLinkedTicketIds(record)
 * 结果（周期筛选下与相邻「关联反馈(本周期)」列同 resolver，两列数字永远同源）；
 * 周期窗口外工单在索引缺失时按工单号懒加载补全（per-actionId 单元格自取数模式的历史先例；
 * 复用修正② actionId 级模块缓存，同行关联反馈 cell 与本 cell 共享一次 fetch）。
 *
 * 12-21 跨档关联同步 + 口径统一：回访/溯源可关联任意档举措，投诉工单也可关联用后即评档举措，
 * 故各非巡检档一律 = 工单产品 + 回访/溯源产品合并（post_use 档不再只含回访/溯源产品）。
 * 数据由宿主按当前页举措 ID 批量查完后经 postUseSources 传入（null = 批量数据未到）。
 *
 * @param {Object} props
 * @param {ActionItem} props.record
 * @param {'ticket' | 'post_use' | 'observation' | 'api_patrol'} props.source - 举措档位
 * @param {string[]} props.linkedTicketIds - resolveLinkedTicketIds(record) 结果（禁止直接传 record.linkedTicketIds）
 * @param {Map<string, FeedbackRecord>} [props.feedbackByTicketId] - 页面工单索引（周期缓存）
 * @param {{ traces: any[], visits: any[] } | null} [props.postUseSources] - 本举措的回访/溯源关联（宿主批量查询结果）
 * @param {string} [props.title]
 */
export default function ImpactedProductsCell({
  record,
  source,
  linkedTicketIds,
  feedbackByTicketId,
  postUseSources,
  title = '影响产品',
}) {
  const ids = useMemo(
    () => [...new Set((linkedTicketIds || []).map((id) => String(id).trim()).filter(Boolean))],
    [linkedTicketIds],
  )

  // ── 非巡检档：工单索引缺失的号按需补拉（周期窗口外工单），结果进小缓存 ──
  const [backfillByTicketId, setBackfillByTicketId] = useState(() => new Map())
  const missingIds = useMemo(
    () => ids.filter((ticketId) => !feedbackByTicketId?.has(ticketId) && !backfillByTicketId.has(ticketId)),
    [ids, feedbackByTicketId, backfillByTicketId],
  )

  useEffect(() => {
    if (source === 'api_patrol') return undefined
    if (!missingIds.length) return undefined
    let cancelled = false
    fetchFeedbackRecordsByTicketIds(missingIds, getApiStorageAdapter())
      .then((records) => {
        if (cancelled || !records.length) return
        setBackfillByTicketId((prev) => {
          let changed = false
          const next = new Map(prev)
          for (const rec of records) {
            const ticketId = String(rec?.ticketId ?? '').trim()
            if (!ticketId || prev.has(ticketId) || feedbackByTicketId?.has(ticketId)) continue
            next.set(ticketId, rec)
            changed = true
          }
          return changed ? next : prev
        })
      })
      .catch(() => {
        // 拉取失败保持「加载中…」展示态（missing 不清空），不误显 —
      })
    return () => {
      cancelled = true
    }
    // feedbackByTicketId 引用稳定（页面 useMemo 产物）；missingIds 是派生数组，仅长度变化触发重拉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, missingIds.length])

  // ── 回访/溯源关联产品（12-21 跨档关联同步）：宿主按当前页举措 ID 批量查完后传入，单元格不逐行请求 ──
  const postUseProducts = useMemo(
    () => buildImpactedProductsFromPostUseItems([
      ...(postUseSources?.traces || []),
      ...(postUseSources?.visits || []),
    ]),
    [postUseSources],
  )

  // ── 聚合：各非巡检档同构（12-21 口径统一）= 工单产品 + 回访/溯源产品合并 ──
  const products = useMemo(() => {
    if (source === 'api_patrol') return []
    const records = ids
      .map((ticketId) => feedbackByTicketId?.get(ticketId) || backfillByTicketId.get(ticketId))
      .filter(Boolean)
    return mergeImpactedProducts(buildImpactedProductsFromRecords(records), postUseProducts)
  }, [source, ids, feedbackByTicketId, backfillByTicketId, postUseProducts])

  // loading 判据（各非巡检档同构）：已有可显示的产品（工单/回访/溯源）即不阻塞首帧；
  // 尚无任何产品时，批量数据未到（严格 null；undefined = 宿主不提供，不等待）或仍有缺失工单
  // 在补拉 → 显示加载中，不误显 —。
  const loading =
    products.length === 0 && (postUseSources === null || (ids.length > 0 && missingIds.length > 0))

  if (source === 'api_patrol') return <Typography.Text type="secondary">—</Typography.Text>
  if (loading) {
    return (
      <Typography.Text type="secondary" className="text-xs">
        加载中…
      </Typography.Text>
    )
  }
  if (!products.length) return <Typography.Text type="secondary">—</Typography.Text>

  const inlineText = products.map((p) => p.name).join(', ')
  const popoverContent = (
    <div className="min-w-[10rem] max-w-[16rem]">
      <Typography.Text type="secondary" className="mb-1 block text-xs">
        共 {products.length} 个产品 · 按关联条数
      </Typography.Text>
      {products.map((p) => (
        <Typography.Text key={p.name} className="block text-xs text-ink-800">
          {p.name} {p.count} 条
        </Typography.Text>
      ))}
    </div>
  )

  return (
    <Popover content={popoverContent} title={title} trigger="hover" getPopupContainer={() => document.body}>
      <span className="block max-w-full overflow-hidden whitespace-nowrap text-ellipsis text-xs text-ink-800">
        {inlineText}
      </span>
    </Popover>
  )
}
