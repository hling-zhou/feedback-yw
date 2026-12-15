import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * C0 并集口径守卫（12-14 拍板 #7）：三个「新建归属」产品下拉
 * （ActionItemSelect / TicketTodoSelect / Actions 添加举措弹窗）必须统一走
 * getAnalysisEnabledProducts()（enabled || analysisPostUseRating）——shared_bw
 * 这类「仅开用后即评」的产品要选得到，双关全关的产品不进。
 *
 * 守卫形态说明（沿 ActionItemSelect.productKeyGuard 先例）：buildProductSelectOptions
 * 是组件私有函数、renderToStaticMarkup 走不到目录缓存形态，按源码断言锁接线：
 * ① 两组件主体循环 + 添加弹窗派生全部换成 getAnalysisEnabledProducts；
 * ② getEnabledProducts 单开关不再被这三处消费；
 * ③ Actions.jsx 筛选器 productOptions（11-24 收窄口径）不受牵连，弹窗必须另有专名
 *    （addFormProductOptions）——防「弹窗回潮用回筛选器收窄口径」的半吊子接线。
 * 行为面由 analysisScope.test.js 三开关用例红绿证明（仅工单/仅用后即评/全关）。
 */
describe('C0 新建归属产品下拉并集口径（12-14 拍板 #7）', () => {
  const componentDir = path.dirname(fileURLToPath(import.meta.url))
  const readSource = (name) => fs.readFileSync(path.join(componentDir, name), 'utf-8')

  it('ActionItemSelect：主体循环换并集，归一兜底三级回退保留', () => {
    const src = readSource('ActionItemSelect.jsx')
    expect(src).toMatch(/import \{ getAnalysisEnabledProducts \} from '\.\.\/lib\/productCatalog\/analysisScope\.js'/)
    expect(src).toMatch(/for \(const product of getAnalysisEnabledProducts\(\)\)/)
    // 兜底链保留：目录中文名 → taxonomy → key
    expect(src).toMatch(/getCatalogProduct\(pk\)\?\.name/)
    expect(src).toMatch(/getProductByKey\(pk\)\?\.name/)
    // 旧单开关回潮即红
    expect(src).not.toMatch(/getEnabledProducts/)
  })

  it('TicketTodoSelect：主体循环换并集', () => {
    const src = readSource('TicketTodoSelect.jsx')
    expect(src).toMatch(/import \{ getAnalysisEnabledProducts \} from '\.\.\/lib\/productCatalog\/analysisScope\.js'/)
    expect(src).toMatch(/for \(const product of getAnalysisEnabledProducts\(\)\)/)
    expect(src).not.toMatch(/getEnabledProducts/)
  })

  it('Actions 添加举措弹窗：脱离筛选器收窄口径，弹窗专用并集清单', () => {
    const pagesDir = path.resolve(componentDir, '../pages')
    const src = fs.readFileSync(path.join(pagesDir, 'Actions.jsx'), 'utf-8')
    // 弹窗派生：getAnalysisEnabledProducts(catalogProductsForFilters)
    expect(src).toMatch(/getAnalysisEnabledProducts\(catalogProductsForFilters\)/)
    // 弹窗 Select 必须消费弹窗专名，不许回潮筛选器收窄口径
    expect(src).toMatch(/options=\{addFormProductOptions\}/)
    expect(src).not.toMatch(/options=\{productOptions\}[^}]*\/>\s*<\/Form\.Item>\s*<Form\.Item\s+name="content"/)
    // 筛选器 productOptions 本身保留（复合筛选器 11-24 收窄口径不动）
    expect(src).toMatch(/buildActionItemProductFilterOptions\(scopeItemsForFilters/)
  })

  it('弹窗清单形态：[{value: key, label: name}] 直出目录条目', () => {
    const pagesDir = path.resolve(componentDir, '../pages')
    const src = fs.readFileSync(path.join(pagesDir, 'Actions.jsx'), 'utf-8')
    expect(src).toMatch(/value: product\.key,\s*\n\s*label: product\.name,/)
  })
})
