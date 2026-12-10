// @vitest-environment node
/**
 * 复制图标守卫（12-10）：拦「无声下线」回潮。
 *
 * 背景：10-28 抽屉复制 icon 曾因 HTTP 非安全上下文 execCommand 假成功
 * 整体下线（COPY_ICON_ENABLED=false），期间用户反馈「没看到复制 icon」
 * 长期无人知晓。12-10 恢复——同一工具函数 copyTextToClipboard 已在
 * 竞对·数据不一致清理模块（resid 复制）上线实测可用。
 *
 * 本守卫红绿自证：把 COPY_ICON_ENABLED 改回 false 时，用例 1 变红；
 * value 为空不渲染的行为同时被用例 2 锁定（防反向回潮：空值渲染出
 * 复制空串的死 icon）。
 */
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ActionCopyIcon from './ActionCopyIcon.jsx'

describe('ActionCopyIcon 复制图标守卫', () => {
  it('开关开启且有值：渲染出可点击的复制 icon（开关回退 false 时本用例红）', () => {
    const html = renderToStaticMarkup(<ActionCopyIcon value="客户A" />)
    expect(html).toContain('aria-label="复制"')
    expect(html).toContain('role="button"')
  })

  it('value 为空/空白：不渲染（复制空串无意义）', () => {
    expect(renderToStaticMarkup(<ActionCopyIcon value="" />)).toBe('')
    expect(renderToStaticMarkup(<ActionCopyIcon value="   " />)).toBe('')
    expect(renderToStaticMarkup(<ActionCopyIcon value={null} />)).toBe('')
    expect(renderToStaticMarkup(<ActionCopyIcon />)).toBe('')
  })

  it('className 透传：自定义类名出现在输出上', () => {
    const html = renderToStaticMarkup(<ActionCopyIcon value="x" className="mt-1" />)
    expect(html).toContain('mt-1')
  })
})
