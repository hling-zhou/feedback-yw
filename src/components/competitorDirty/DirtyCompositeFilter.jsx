import { useMemo } from 'react'
import CompositeFilter from '../filters/CompositeFilter.jsx'

/**
 * 竞对·数据不一致清理列表复合搜索（12-08 拍板）。
 * 复用通用 CompositeFilter 外壳（PatrolCompositeFilter 同款形态）：
 * - 文本字段（资源类型/资源 ID/账号名称）：text 编辑器 → 后端各字段 LIKE 模糊匹配
 * - 枚举字段（优先级）：enum 编辑器 → options 外层注入
 * 搜索与产品 tab/状态卡片筛选并行独立。
 */

/** @typedef {'priority'|'type'|'resid'|'userName'} DirtyFilterKey */
/** @typedef {Record<string, string>} DirtyFilterValues */

const GROUPS = [
  { label: '文本搜索', keys: ['type', 'resid', 'userName'] },
  { label: '属性筛选', keys: ['priority'] },
]

const LABELS = {
  type: '资源类型',
  resid: '资源 ID',
  userName: '账号名称',
  priority: '优先级',
}

const ENUM_KEYS = new Set(['priority'])

/**
 * @param {Object} props
 * @param {DirtyFilterValues} props.filters
 * @param {(next: DirtyFilterValues) => void} props.onFiltersChange
 * @param {() => void} props.onClearFilters
 */
export default function DirtyCompositeFilter({ filters, onFiltersChange, onClearFilters }) {
  const config = useMemo(() => ({
    groups: GROUPS,
    labels: LABELS,
    getEditorKind: (key) => (ENUM_KEYS.has(key) ? 'enum' : 'text'),
    listActiveChipKeys: (values) =>
      /** @type {DirtyFilterKey[]} */ (Object.keys(LABELS)).filter((k) => String(values[k] || '').trim() !== ''),
    countActive: (values) =>
      Object.keys(LABELS).filter((k) => String(values[k] || '').trim() !== '').length,
    formatChipLabel: (key, values) => {
      const v = String(values[key] || '')
      if (ENUM_KEYS.has(key)) return `${LABELS[key]}：${v === 'high' ? '高' : v === 'medium' ? '中' : '低'}`
      return `${LABELS[key]}：${v}`
    },
    isAddDisabled: () => false,
    normalizeEditorKey: (key) => key,
    readDraftValue: (key, values) => (ENUM_KEYS.has(key) ? (values[key] || undefined) : (values[key] || '')),
    buildPatchFromDraft: (key, draft) => ({ [key]: ENUM_KEYS.has(key)
      ? (draft == null ? '' : String(draft))
      : String(draft || '').trim() }),
    isDraftValid: (key, draft) => (ENUM_KEYS.has(key)
      ? draft != null && String(draft) !== ''
      : String(draft || '').trim() !== ''),
    applyPatch: (key, patch, current) => ({ ...current, ...patch }),
    clearKey: (key, current) => {
      const next = { ...current }
      delete next[key]
      return next
    },
    listEnumOptions: () => [
      { label: '高', value: 'high' },
      { label: '中', value: 'medium' },
      { label: '低', value: 'low' },
    ],
  }), [])

  return (
    <CompositeFilter
      filters={filters}
      onFiltersChange={onFiltersChange}
      onClearFilters={onClearFilters}
      config={config}
      className="min-w-0 flex-1"
    />
  )
}
