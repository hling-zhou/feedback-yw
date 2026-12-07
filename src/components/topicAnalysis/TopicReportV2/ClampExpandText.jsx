import { useState } from 'react'

/**
 * 三行截断 + 就地展开（12-07 ②③章易读性拍板）。
 *
 * 截断先例：FeedbackDrawer HANDLING_PREVIEW_MAX_LINES=5（720px 抽屉，就地弹窗）——
 * 本组件是「就地展开」变体（引文/假说属阅读型内容，走展开而非弹窗）。
 *
 * 阈值权衡（为何 180 而非抽屉口径 156）：②③章渲染在整页容器（内容宽约
 * 900-1200px，13px 正文约 60-80 全角字/行）。阈值偏低 → 个别视口下按钮
 * 「点了无高度变化」（无害）；偏高 → 文本被截断却无展开入口（有害）。
 * 取窄屏常见 60 字/行 × 3 行 = 180，宁可多显按钮不藏文。
 *
 * 阈值是展示层近似，不参与数据判定——不截断全文，只限制默认可见高度。
 */
const CLAMP_LINE_COUNT = 3
const CLAMP_THRESHOLD = 180

/**
 * @param {{ text: string, className?: string, toggleClassName?: string, threshold?: number }} props
 */
export default function ClampExpandText({ text, className = '', toggleClassName = '', threshold = CLAMP_THRESHOLD }) {
  const [expanded, setExpanded] = useState(false)
  const value = String(text ?? '')
  const needsClamp = value.length > threshold
  return (
    <div className={className}>
      <p
        className={
          expanded || !needsClamp
            ? 'whitespace-pre-wrap leading-relaxed'
            : `line-clamp-${CLAMP_LINE_COUNT} whitespace-pre-wrap leading-relaxed`
        }
      >
        {value}
      </p>
      {needsClamp ? (
        <button
          type="button"
          className={`text-xs text-ink-400 hover:text-ink-600 ${toggleClassName}`}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? '收起' : '展开全文'}
        </button>
      ) : null}
    </div>
  )
}
