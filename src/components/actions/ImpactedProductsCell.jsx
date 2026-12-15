import { useEffect, useMemo, useState } from 'react'
import { Popover, Typography } from 'antd'
import { fetchFeedbackRecordsByTicketIds } from '../../lib/linkedTicketBackfill.js'
import { getApiStorageAdapter } from '../../storage/apiStorageAdapter.js'
import { listPostUseActionSources } from '../../lib/postUseActionClient.js'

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
 * post_use 溯源/回访条目解产品名（与 PostUseLinkedFeedbackCell 气泡「产品：」行同判据）。
 * @param {{ product?: string; productName?: string }[]} items
 * @returns {{ name: string; count: number }[]}
 */
/**
 * post_use 溯源/回访条目解产品名（与 PostUseLinkedFeedbackCell 气泡「产品：」行同判据；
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
 * 周期窗口外工单在索引缺失时按工单号懒加载补全（先例：PostUseLinkedFeedbackCell per-actionId fetch；
 * 复用修正② actionId 级模块缓存，同行关联反馈 cell 与本 cell 共享一次 fetch）。
 *
 * @param {Object} props
 * @param {ActionItem} props.record
 * @param {'ticket' | 'post_use' | 'observation' | 'api_patrol'} props.source - 举措档位
 * @param {string[]} props.linkedTicketIds - resolveLinkedTicketIds(record) 结果（禁止直接传 record.linkedTicketIds）
 * @param {Map<string, FeedbackRecord>} [props.feedbackByTicketId] - 页面工单索引（周期缓存）
 * @param {string} [props.title]
 */
export default function ImpactedProductsCell({
  record,
  source,
  linkedTicketIds,
  feedbackByTicketId,
  title = '影响产品',
}) {
  const ids = useMemo(
    () => [...new Set((linkedTicketIds || []).map((id) => String(id).trim()).filter(Boolean))],
    [linkedTicketIds],
  )

  // ── ticket/observation 档：工单索引缺失的号按需补拉（周期窗口外工单），结果进小缓存 ──
  const [backfillByTicketId, setBackfillByTicketId] = useState(() => new Map())
  const missingIds = useMemo(
    () => ids.filter((ticketId) => !feedbackByTicketId?.has(ticketId) && !backfillByTicketId.has(ticketId)),
    [ids, feedbackByTicketId, backfillByTicketId],
  )

  useEffect(() => {
    if (source === 'api_patrol' || source === 'post_use') return undefined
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

  // ── post_use 档：关联溯源/回访产品去重（修正②缓存与关联反馈 cell 共享一次 fetch）──
  const [postUseProducts, setPostUseProducts] = useState(null)
  useEffect(() => {
    if (source !== 'post_use') return undefined
    let cancelled = false
    listPostUseActionSources(record.id)
      .then((res) => {
        if (cancelled) return
        setPostUseProducts(buildImpactedProductsFromPostUseItems([...(res?.traces || []), ...(res?.visits || [])]))
      })
      .catch(() => {
        if (cancelled) return
        setPostUseProducts([])
      })
    return () => {
      cancelled = true
    }
  }, [source, record.id])

  // ── 聚合：各档产品清单 ──
  const products = useMemo(() => {
    if (source === 'api_patrol') return []
    if (source === 'post_use') return postUseProducts || []
    const records = ids
      .map((ticketId) => feedbackByTicketId?.get(ticketId) || backfillByTicketId.get(ticketId))
      .filter(Boolean)
    return buildImpactedProductsFromRecords(records)
  }, [source, ids, feedbackByTicketId, backfillByTicketId, postUseProducts])

  // loading 判据：post_use 数据未到（null）即 loading——SSR 首帧与 fetch 未回均不误显 —
  const loading =
    source === 'post_use'
      ? postUseProducts === null
      : ids.length > 0 && products.length === 0 && missingIds.length > 0

  if (source === 'api_patrol') return <Typography.Text type="secondary">—</Typography.Text>
  if (!ids.length && source !== 'post_use') return <Typography.Text type="secondary">—</Typography.Text>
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
