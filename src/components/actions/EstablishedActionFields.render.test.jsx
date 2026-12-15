import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('../ActionItemSelect.jsx', () => ({
  default: () => <div data-testid="action-item-select" />,
}))

const { default: EstablishedActionFields } = await import('./EstablishedActionFields.jsx')

/**
 * V3 确立举措 Radio 双模式渲染测试（C1）。
 *
 * 覆盖三态（V3 状态映射）：
 * ① 未确立（actionId 空）→ 默认「选择已有」，渲染库选择器；
 * ② 已确立 · 库选（establishedMode='library'）→ 「选择已有」+ 库选择器；
 * ③ 已确立 · 手建（establishedMode='manual' / 存量无标注有 actionId）→ 「新增」+ 归属产品下拉。
 * 以及风险面①（存量无标注宁默认手建态）、props 语义保留（内容/详情/排期受控）。
 *
 * 注意：radio 值/切换确认弹窗依赖交互与 antd Modal，SSR 静态断言只锁落位渲染；
 * 交互面（确认弹窗/模式切换）由真机验收（计划批次 C 验收点）。
 */

describe('EstablishedActionFields V3 radio 双模式（C1）', () => {
  it('未确立态：默认「选择已有」，渲染库选择器面板', () => {
    const html = renderToStaticMarkup(
      <EstablishedActionFields productKey="eip" actionId="" establishedAction="" />,
    )
    expect(html).toContain('确立方式')
    expect(html).toContain('选择已有')
    expect(html).toContain('新增')
    expect(html).toContain('从举措库选择')
    // 未确立时无归属产品下拉
    expect(html).not.toContain('归属产品')
  })

  it('库选态（establishedMode=library）：「选择已有」面板 + 库选择器', () => {
    const html = renderToStaticMarkup(
      <EstablishedActionFields
        productKey="eip"
        actionId="act-1"
        establishedAction="已有举措内容"
        establishedMode="library"
        linkedFromLibrary
      />,
    )
    expect(html).toContain('从举措库选择')
    expect(html).not.toContain('归属产品')
  })

  it('12-15 验收反馈 1a：library 未选中时隐藏三字段（只留库选择行），选中后显示且只读', () => {
    // 未选中（actionId 空）：举措内容/详情/排期全隐藏
    const unselected = renderToStaticMarkup(
      <EstablishedActionFields productKey="eip" actionId="" establishedAction="" establishedMode="library" />,
    )
    expect(unselected).toContain('从举措库选择')
    expect(unselected).not.toContain('举措内容')
    expect(unselected).not.toContain('举措详情')
    expect(unselected).not.toContain('排期')
    // 选中后（actionId 非空）：三字段显示且只读（disabled 属性落 DOM）
    const selected = renderToStaticMarkup(
      <EstablishedActionFields
        productKey="eip"
        actionId="act-1"
        establishedAction="已选举措内容"
        establishedMode="library"
        linkedFromLibrary
      />,
    )
    expect(selected).toContain('举措内容')
    expect(selected).toContain('已选举措内容')
    expect(selected).toContain('举措详情')
    expect(selected).toContain('排期')
    expect(selected).toContain('disabled')
  })

  it('12-15 验收反馈 1a：巡检宿主形态（未传 linkedFromLibrary）选库后三字段仍显示', () => {
    // 巡检宿主只维护 actionId（无 linkedFromLibrary prop）——显隐判据不得依赖 linkedFromLibrary
    const html = renderToStaticMarkup(
      <EstablishedActionFields
        productKey="eip"
        source="api_patrol"
        actionId="act-patrol-1"
        establishedAction="巡检选中举措"
        establishedMode="library"
      />,
    )
    expect(html).toContain('巡检选中举措')
    expect(html).toContain('disabled')
  })

  it('手建态（establishedMode=manual）：「新增」面板 + 归属产品下拉 + 预填内容', () => {
    const html = renderToStaticMarkup(
      <EstablishedActionFields
        productKey="eip"
        actionId="act-2"
        establishedAction="手建举措内容"
        establishedActionDetail="手建详情"
        establishedMode="manual"
      />,
    )
    expect(html).toContain('归属产品')
    expect(html).not.toContain('从举措库选择')
    // 预填内容回显（受控 props 语义保留）
    expect(html).toContain('手建举措内容')
  })

  it('风险面①：存量无模式标注但有 actionId → 宁默认手建态（新增面板）', () => {
    const html = renderToStaticMarkup(
      <EstablishedActionFields
        productKey="eip"
        actionId="act-legacy"
        establishedAction="存量手建举措"
        establishedMode={null}
      />,
    )
    expect(html).toContain('归属产品')
    expect(html).not.toContain('从举措库选择')
  })

  it('仅内容无 actionId（历史文本遗留）也落手建态可编辑', () => {
    const html = renderToStaticMarkup(
      <EstablishedActionFields productKey="eip" establishedAction="只有内容无 id" />,
    )
    expect(html).toContain('归属产品')
  })

  it('resolveEstablishedModeState 纯函数：四类落位判定', async () => {
    const { resolveEstablishedModeState, buildNewActionProductOptions } = await import(
      './EstablishedActionFields.jsx'
    )
    expect(resolveEstablishedModeState({})).toBe('library')
    expect(resolveEstablishedModeState({ establishedMode: 'library' })).toBe('library')
    expect(resolveEstablishedModeState({ establishedMode: 'manual' })).toBe('manual')
    expect(resolveEstablishedModeState({ actionId: 'a1' })).toBe('manual')
    expect(resolveEstablishedModeState({ establishedAction: '内容' })).toBe('manual')
  })

  it('buildNewActionProductOptions 纯函数：目录缓存空时原样兜底', async () => {
    const { buildNewActionProductOptions } = await import('./EstablishedActionFields.jsx')
    // 目录缓存未加载（builtin 结构含 eip/vpc enabled）→ 至少含并集主体
    const options = buildNewActionProductOptions('eip')
    const values = options.map((o) => o.value)
    expect(values).toContain('eip')
    expect(values).toContain('vpc')
    // 当前 key 不在目录（自定义产品）→ 补一项兜底
    const custom = buildNewActionProductOptions('custom_unknown_key')
    expect(custom.map((o) => o.value)).toContain('custom_unknown_key')
  })
})
