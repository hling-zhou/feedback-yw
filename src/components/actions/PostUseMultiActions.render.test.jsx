import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import PostUseMultiActions from './PostUseMultiActions.jsx'

describe('PostUseMultiActions rendering', () => {
  it('shows the empty list and add entry for editable records', () => {
    const html = renderToStaticMarkup(
      <PostUseMultiActions ownerType="trace" ownerId="trace-1" productKey="云专线" open={false} canEdit />,
    )
    expect(html).toContain('确立举措（0）')
    expect(html).toContain('添加举措')
    expect(html).toContain('暂无确立举措')
  })

  it('keeps the list visible without an add entry for read-only records', () => {
    const html = renderToStaticMarkup(
      <PostUseMultiActions ownerType="visit" ownerId="visit-1" productKey="云专线" open={false} canEdit={false} />,
    )
    expect(html).toContain('确立举措（0）')
    expect(html).not.toContain('添加举措')
  })

  it('library select queries all sources — no source="post_use" pin (12-21 拍板：三宿主统一口径)', async () => {
    // 源码层断言（SSR 不执行 useEffect，查询参数不进静态标记）：回访/溯源抽屉「从举措库选择」
    // 此前写死 source="post_use"，只能选到用后即评档；12-21 放开后与工单抽屉同口径（不带 source =
    // 查该产品全部档）。回潮即红。
    const fs = await import('node:fs')
    const source = fs.readFileSync(new URL('./PostUseMultiActions.jsx', import.meta.url), 'utf8')
    const selectBlock = source.slice(source.indexOf('<ActionItemSelect'), source.indexOf('/>', source.indexOf('<ActionItemSelect')))
    expect(selectBlock).toContain('<ActionItemSelect')
    expect(selectBlock).not.toMatch(/\bsource\s*=/)
  })
})
