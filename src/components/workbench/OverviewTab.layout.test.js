import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('OverviewTab journey map', () => {
  it('hosts the combined journey map with source switcher', () => {
    const overview = fs.readFileSync(new URL('./OverviewTab.jsx', import.meta.url), 'utf8')
    const map = fs.readFileSync(new URL('./OverviewJourneyMap.jsx', import.meta.url), 'utf8')
    expect(overview).toContain('OverviewJourneyMap')
    expect(map).toContain('全部反馈')
    expect(map).toContain('投诉仅含客户体验类')
    expect(map).toContain('sourceFilter')
    expect(map).toContain('resolveJourneyComparisonWindow')
    expect(map).toContain('useMonthlyAverage')
    expect(map).toContain('对比')
  })

  it('mounts the single-product experience trend panel after 行动建议', () => {
    const overview = fs.readFileSync(new URL('./OverviewTab.jsx', import.meta.url), 'utf8')
    expect(overview).toContain('ProductExperienceTrendPanel')
    expect(overview).toContain('product={product}')
    expect(overview).toContain('onProductChange={setProduct}')
    expect(overview).toContain('storedTrends={storedWorkbench?.productExperienceTrend}')
    expect(overview).toContain('workbench={storedWorkbench}')
    // 顺序：行动建议之后、用户旅程之前
    expect(overview.indexOf('<ActionRecsPanel')).toBeLessThan(
      overview.indexOf('<ProductExperienceTrendPanel'),
    )
    expect(overview.indexOf('<ProductExperienceTrendPanel')).toBeLessThan(
      overview.indexOf('<OverviewJourneyMap'),
    )
  })

  it('keeps journey product dropdown counts in sync with the source switcher (12-12 联动修正)', () => {
    // 计数源必须经 filterRecordsByJourneySource(currentRecords, sourceFilter) 收窄，
    // 与旅程图数据（buildJourneyStages 内同款过滤）同口径——回潮即红。
    const map = fs.readFileSync(new URL('./OverviewJourneyMap.jsx', import.meta.url), 'utf8')
    expect(map).toContain('filterRecordsByJourneySource(currentRecords, sourceFilter)')
    expect(map).toContain('listProducts(productCountRecords)')
  })
})
