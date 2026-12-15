import { useMemo, useState } from 'react'
import { Collapse, DatePicker, Form, Input, Modal, Radio, Select, Typography } from 'antd'
import dayjs from 'dayjs'
import ActionItemSelect from '../ActionItemSelect.jsx'
import { getAnalysisEnabledProducts } from '../../lib/productCatalog/analysisScope.js'
import { getCatalogProduct } from '../../lib/productCatalog.js'
import { getProductByKey } from '../../lib/taxonomyLoader.js'
import { resolveProductKeyToCatalog } from '../../lib/productCatalog/resolveProductKeyToCatalog.js'
import {
  ESTABLISHED_ACTION_DETAIL_MAX_LENGTH,
  ESTABLISHED_ACTION_MAX_LENGTH,
} from '../../domain/establishedAction.js'
import { normalizeActionSchedule } from '../../domain/actionSchedule.js'
import { getActionItemDisplayScheduleAt } from '../../domain/requirementTicketProgress.js'

/** @typedef {import('../../domain/actionItem.js').ActionItem} ActionItem */

/**
 * 新增面板产品下拉选项（12-14 C0/C1 并集口径，与 ActionItemSelect 同判据）：
 * 分析范围产品（enabled || analysisPostUseRating）为主体；当前 key 归一后不在
 * 并集清单（未入目录的自定义产品）时补一项——label 优先目录中文名、再 taxonomy、
 * 最后 key。宿主传入的 productKey 可能是目录 key/中文名/规格名，先归一。
 * @param {string | undefined} currentProductKey
 */
export function buildNewActionProductOptions(currentProductKey) {
  /** @type {Map<string, string>} */
  const map = new Map()
  for (const product of getAnalysisEnabledProducts()) {
    const key = product.key?.trim()
    if (!key) continue
    map.set(key, product.name?.trim() || key)
  }
  const pk = resolveProductKeyToCatalog(currentProductKey)
  if (pk && !map.has(pk)) {
    const catalogName = getCatalogProduct(pk)?.name?.trim()
    // getProductByKey 返回宽 object 类型（无 @returns 声明），断言形态后取 name（同 ActionItemSelect 兜底链）
    const taxonomyProduct = /** @type {{ name?: string } | undefined} */ (getProductByKey(pk))
    const taxonomyName = catalogName || taxonomyProduct?.name?.trim()
    map.set(pk, taxonomyName || pk)
  }
  return [...map.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
}

/**
 * 打开抽屉时的 radio 落位判定（V3 状态映射 + 风险面①）：
 * - 未确立（actionId 空且内容空）→ 'library'（默认「选择已有」）；
 * - 已确立 · 库选（establishedMode === 'library'）→ 'library'；
 * - 其余（含手建已存在、存量无模式标注）→ 'manual'——存量兼容判定宁默认手建态，
 *   不误锁库选态（linkedFromLibrary 单 actionId 判据无法区分库选/手建）。
 * @param {{ actionId?: string; establishedAction?: string; establishedMode?: 'library' | 'manual' | null }} state
 * @returns {'library' | 'manual'}
 */
export function resolveEstablishedModeState(state) {
  const mode = state?.establishedMode
  if (mode === 'library' || mode === 'manual') return mode
  const hasActionId = Boolean(String(state?.actionId || '').trim())
  const hasContent = Boolean(String(state?.establishedAction || '').trim())
  if (!hasActionId && !hasContent) return 'library'
  return 'manual'
}

/**
 * @param {Object} props
 * @param {string} [props.productKey] - 宿主产品 key（工单产品，作为两面板产品默认值）
 * @param {string} [props.actionId]
 * @param {'ticket' | 'post_use' | 'api_patrol'} [props.source]
 * @param {string} [props.establishedAction]
 * @param {string} [props.establishedActionDetail]
 * @param {string} [props.actionSchedule]
 * @param {boolean} [props.linkedFromLibrary]
 * @param {'library' | 'manual' | null} [props.establishedMode] - 显式确立模式（V3 风险面①；
 *   存量无标注传 null，按 actionId/内容兜底判定，宁默认手建态）
 * @param {string} [props.selectedProductKey] - 新增面板当前产品 key（受控；缺省回退归一化宿主产品）
 * @param {boolean} [props.disabled]
 * @param {(item: ActionItem) => void} [props.onSelect]
 * @param {() => void} [props.onClear]
 * @param {(value: string) => void} [props.onContentChange]
 * @param {(value: string) => void} [props.onDetailChange]
 * @param {(value: string) => void} [props.onScheduleChange]
 * @param {(mode: 'library' | 'manual') => void} [props.onModeChange] - 模式落位/切换通知（宿主记录显式模式）
 * @param {(productKey: string) => void} [props.onNewActionProductChange] - 新增面板改选产品（宿主落 productOverride 用）
 */
export default function EstablishedActionFields({
  productKey,
  actionId,
  source,
  establishedAction,
  establishedActionDetail,
  actionSchedule,
  linkedFromLibrary = false,
  establishedMode = null,
  selectedProductKey,
  disabled = false,
  onSelect,
  onClear,
  onContentChange,
  onDetailChange,
  onScheduleChange,
  onModeChange,
  onNewActionProductChange,
}) {
  // V3：radio 模式落位（库选态/手建预填态）；宿主已传显式 establishedMode 时以它为准。
  const [mode, setMode] = useState(() =>
    resolveEstablishedModeState({ actionId, establishedAction, establishedMode }),
  )
  const [switchConfirmOpen, setSwitchConfirmOpen] = useState(false)
  const [pendingMode, setPendingMode] = useState(/** @type {'library' | 'manual' | null} */ (null))

  const hasEstablished = Boolean(
    String(actionId || '').trim() || String(establishedAction || '').trim(),
  )

  const newActionProductOptions = useMemo(
    () => buildNewActionProductOptions(productKey),
    [productKey],
  )

  // 新增面板产品：受控值缺省时回退归一化宿主产品（默认当前产品，可改选 = 需求 1 核心）。
  const newActionProductValue = selectedProductKey || resolveProductKeyToCatalog(productKey)

  const handleModeChange = (nextMode) => {
    if (nextMode === mode) return
    // 风险面②：已确立状态切模式 = 丢弃既有确立结果，须确认；未确立自由切换。
    if (hasEstablished) {
      setPendingMode(nextMode)
      setSwitchConfirmOpen(true)
      return
    }
    setMode(nextMode)
    onModeChange?.(nextMode)
  }

  const confirmSwitchMode = () => {
    if (pendingMode && pendingMode !== mode) {
      // 切换 = 清空当前确立结果（宿主 onClear 语义：解除关联 + 清面板），再落新 radio。
      onClear?.()
      setMode(pendingMode)
      onModeChange?.(pendingMode)
    }
    setPendingMode(null)
    setSwitchConfirmOpen(false)
  }

  const libraryLinked = linkedFromLibrary && Boolean(actionId?.trim())
  // 12-15 验收反馈 1a：显隐/只读判据 = library 模式已选中库举措（actionId 非空）。
  // 不用 linkedFromLibrary——巡检宿主未维护该冗余 prop（恒 false），actionId 是三宿主共有的选中事实。
  const librarySelected = mode === 'library' && Boolean(actionId?.trim())
  // 「选择已有」已选中：内容/详情/排期只读回显（以库为准）；「新增」模式恒可编辑。
  const fieldsDisabled = disabled || librarySelected
  // 「选择已有」未选中时隐藏三字段（只留「从举措库选择」一行）；选中后显示且只读。
  const showActionFields = mode === 'manual' || librarySelected
  const normalized = normalizeActionSchedule(actionSchedule)
  const parsed = normalized ? dayjs(normalized, 'YYYY-MM-DD', true) : null
  const schedulePickerValue = parsed?.isValid() ? parsed : null

  const modeSelectOptions = [
    { label: '选择已有', value: 'library' },
    { label: '新增', value: 'manual' },
  ]

  return (
    <Form layout="vertical">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Typography.Text className="shrink-0 text-sm after:content-[':']">
          确立方式
        </Typography.Text>
        <Radio.Group
          value={mode}
          disabled={disabled}
          options={modeSelectOptions}
          onChange={(event) => handleModeChange(event.target.value)}
        />
      </div>

      {mode === 'library' ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Typography.Text className="shrink-0 text-sm after:content-[':']">
            从举措库选择
          </Typography.Text>
          <div className="min-w-0 flex-1">
            <ActionItemSelect
              value={actionId || undefined}
              productKey={productKey}
              source={source}
              disabled={disabled}
              onSelect={(item) => {
                onSelect?.(item)
              }}
              onClear={() => {
                onClear?.()
              }}
            />
          </div>
        </div>
      ) : (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Typography.Text className="shrink-0 text-sm after:content-[':']">
            归属产品
          </Typography.Text>
          <div className="min-w-0 flex-1">
            <Select
              placeholder="选择归属产品"
              className="max-w-[260px]"
              value={newActionProductValue || undefined}
              options={newActionProductOptions}
              disabled={disabled}
              onChange={(next) => {
                onNewActionProductChange?.(String(next || '').trim())
              }}
            />
          </div>
        </div>
      )}

      {showActionFields ? (
        <Form.Item
          label={
            <span className="inline-flex flex-wrap items-center gap-1">
              举措内容
              <Typography.Text type="secondary" className="text-xs font-normal">
                （举措库暂无相匹配的举措时，可直接输入）
              </Typography.Text>
            </span>
          }
          className="!mb-3"
        >
          <Input.TextArea
            rows={3}
            placeholder="默认为空"
            maxLength={ESTABLISHED_ACTION_MAX_LENGTH}
            showCount
            disabled={fieldsDisabled}
            value={establishedAction}
            onChange={(event) => {
              onContentChange?.(event.target.value.slice(0, ESTABLISHED_ACTION_MAX_LENGTH))
            }}
          />
        </Form.Item>
      ) : null}
      {showActionFields ? (
        <Collapse
          ghost
          className="!mb-3 [&_.ant-collapse-header]:!px-0 [&_.ant-collapse-content-box]:!px-0"
          items={[
            {
              key: 'detail',
              label: '举措详情（可选）',
              children: (
                <Input.TextArea
                  rows={3}
                  placeholder="默认为空"
                  maxLength={ESTABLISHED_ACTION_DETAIL_MAX_LENGTH}
                  showCount
                  disabled={fieldsDisabled}
                  value={establishedActionDetail}
              onChange={(event) => {
                onDetailChange?.(
                  event.target.value.slice(0, ESTABLISHED_ACTION_DETAIL_MAX_LENGTH),
                )
              }}
            />
              ),
            },
          ]}
        />
      ) : null}
      {showActionFields ? (
        <Form.Item label="排期" className="!mb-0">
          <DatePicker
            className="w-full"
            format="YYYY-MM-DD"
            placeholder="留空 = 待评估"
            value={schedulePickerValue}
            disabled={fieldsDisabled}
            allowClear={!(mode === 'library' && libraryLinked) && !disabled}
            onChange={(date) => onScheduleChange?.(date ? date.format('YYYY-MM-DD') : '')}
          />
        </Form.Item>
      ) : null}

      <Modal
        title="切换确立方式"
        open={switchConfirmOpen}
        centered
        okText="切换并清空"
        cancelText="取消"
        onOk={confirmSwitchMode}
        onCancel={() => {
          setPendingMode(null)
          setSwitchConfirmOpen(false)
        }}
      >
        <Typography.Paragraph className="!mb-0">
          切换将解除当前工单与该举措的关联，并清空已确立的内容、详情与排期。确认切换？
        </Typography.Paragraph>
      </Modal>
    </Form>
  )
}

export { getActionItemDisplayScheduleAt }
