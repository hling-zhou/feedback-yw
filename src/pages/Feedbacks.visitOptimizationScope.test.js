import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * 省代表回访 tab「生成优化建议」周期范围守卫（2026-12-21 用户拍板）。
 *
 * 背景：待生成计数请求此前不带周期参数 → 按钮上的数字是系统全量；批量生成的月份取自已加载的
 * 回访记录 → 范围随「加载了哪些记录」漂移，记录无合法月份时还会退化为全量跑。
 * 拍板后两处统一取周期覆盖月份（postUseTraceMonths），与产品部溯源 tab 同口径。
 *
 * 行为断言落源码层：计数与生成都是网络副作用，SSR 渲染测试够不着。
 */
describe('Feedbacks 省代表回访 · 优化建议按当前周期', () => {
  const source = fs.readFileSync(new URL('./Feedbacks.jsx', import.meta.url), 'utf8')

  /** 取 `const <name> = useCallback(` / `useMemo(` 起到依赖数组之前的函数体 */
  function bodyOf(name) {
    const start = source.indexOf(`const ${name} = useCallback(`) >= 0
      ? source.indexOf(`const ${name} = useCallback(`)
      : source.indexOf(`const ${name} = useMemo(`)
    expect(start, `${name} 未定义`).toBeGreaterThan(-1)
    const end = source.indexOf('\n  }, [', start)
    expect(end, `${name} 的依赖数组未找到`).toBeGreaterThan(start)
    return source.slice(start, end)
  }

  it('待生成计数请求带周期月份（回潮「不带参数=系统全量」即红）', () => {
    const body = bodyOf('refreshVisitOptimizationPending')
    expect(body).toContain('postUseTraceMonths')
    expect(body).toContain('importMonth=')
    expect(body).not.toContain("apiFetch('/api/post-use-optimization/pending-count')")
  })

  it('计数函数依赖周期月份：切换周期会重新拉取计数', () => {
    const deps = source.slice(
      source.indexOf('\n  }, [', source.indexOf('const refreshVisitOptimizationPending = useCallback(')),
    ).slice(0, 80)
    expect(deps).toContain('postUseTraceMonths')
  })

  it('批量生成只传周期月份，不再从已加载的回访记录推导（回潮「范围随加载记录漂移」即红）', () => {
    const body = bodyOf('runVisitOptimizationEnrichment')
    expect(body).toContain('importMonth: postUseTraceMonths.join(')
    expect(body).not.toContain('customerVisitRecords')
    expect(body).not.toContain('importMonth || r?.visitMonth')
  })

  it('周期月份集合由当前周期起止月展开（季度周期覆盖全部月份）', () => {
    // 展开发生在 postUseLoadMonthIds；postUseTraceMonths 只是把 period:month:YYYY-MM 还原成 YYYY-MM
    const months = bodyOf('postUseLoadMonthIds')
    expect(months).toContain('listMonthsInclusive(')
    expect(months).toContain('currentPeriod.startDate')
    expect(months).toContain('currentPeriod.endDate')
    expect(bodyOf('postUseTraceMonths')).toContain('postUseLoadMonthIds')
  })
})
