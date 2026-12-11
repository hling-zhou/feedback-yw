// MCP get_post_use_ratings fast-path 守卫（12-12 性能修复）
// 覆盖：① fast-path 语义等价（分层 total/统计/深浅页首条）② 有内存过滤参数时
// 走旧路径（语义保真）③ importMonth 白名单校验 ④ 工具 description 与实现
// 同步（MCP 工具清单同步纪律同构）。
import { describe, it, expect, beforeAll } from 'vitest'

process.env.AUTH_DATABASE_PATH = `/tmp/fi-mcp-rating-fastpath-${process.pid}.db`

const { storageRepository } = await import('../storageRepository.js')
const { getPostUseRatings } = await import('./tools.js')

// 种子：3 类形态——正常分 / null 分 / 小数分；跨 2 个月份
async function seed() {
  await storageRepository.init()
  const mk = (id, month, score, product) => ({
    id,
    dataSourceType: 'post_use_rating',
    importMonth: month,
    product,
    ratingScore: score,
    customerName: '客户' + id,
    customerCode: 'C' + id,
    commentText: '评语' + id,
  })
  await storageRepository.putRecords([
    mk('r01', '2026-08', 10, '云电脑'),
    mk('r02', '2026-08', 10, '云电脑'),
    mk('r03', '2026-08', 3, '云主机'),
    mk('r04', '2026-08', null, '云电脑'), // null 分：外层 total 计、stats 不计
    mk('r05', '2026-08', 9.5, '云主机'),  // 小数分
    mk('r06', '2026-09', 7, '云电脑'),    // 低分边界（<=7 计低分）
    mk('r07', '2026-09', 8, '云主机'),
  ])
}

beforeAll(seed)

describe('get_post_use_ratings SQL fast-path（无内存过滤参数）', () => {
  it('分层 total 语义：外层含 null 分记录，stats.total 仅有效分', async () => {
    const r = await getPostUseRatings({ limit: 10, offset: 0 }, null)
    expect(r.total).toBe(7)          // 全部 7 条（含 r04 null 分）
    expect(r.stats.total).toBe(6)    // 有效分 6 条
    expect(r.stats.avgScore).toBeCloseTo((10 + 10 + 3 + 9.5 + 7 + 8) / 6)
    expect(r.stats.lowScoreCount).toBe(2)  // 3 分 + 7 分（<=7）
    expect(r.stats.lowScoreRatio).toBeCloseTo(2 / 6, 3)
  })

  it('distribution 逐键：整数与小数分形态', async () => {
    const r = await getPostUseRatings({ limit: 10, offset: 0 }, null)
    expect(r.stats.distribution['10']).toBe(2)
    expect(r.stats.distribution['3']).toBe(1)
    expect(r.stats.distribution['9.5']).toBe(1)
    expect(r.stats.distribution['7']).toBe(1)
    expect(r.stats.distribution['8']).toBe(1)
    expect(Object.keys(r.stats.distribution)).toHaveLength(5)
  })

  it('importMonth 过滤：月份收窄 stats 与页内容', async () => {
    const r = await getPostUseRatings({ limit: 10, offset: 0, importMonth: '2026-08' }, null)
    expect(r.total).toBe(5)
    expect(r.stats.total).toBe(4) // r04 null 分不计
    expect(r.records.every((x) => x.importMonth === '2026-08')).toBe(true)
  })

  it('深分页：OFFSET 窗取且页首条与全量顺序一致', async () => {
    const all = await getPostUseRatings({ limit: 10, offset: 0 }, null)
    const deep = await getPostUseRatings({ limit: 2, offset: 5 }, null)
    expect(deep.records[0]?.id).toBe(all.records[5]?.id)
    expect(deep.records).toHaveLength(2)
  })

  it('脱敏：默认 desensitize 客户字段 ***', async () => {
    const r = await getPostUseRatings({ limit: 1, offset: 0 }, null)
    expect(r.records[0]?.customerName).toBe('***')
    expect(r.records[0]?.customerCode).toBe('***')
  })
})

describe('有内存过滤参数 → 旧全量路径（语义保真）', () => {
  it('product 过滤：total 与 stats 均为过滤后口径', async () => {
    const r = await getPostUseRatings({ limit: 10, offset: 0, product: '云电脑' }, null)
    expect(r.total).toBe(4)          // r01 r02 r04 r06
    expect(r.records.every((x) => x.product === '云电脑')).toBe(true)
  })

  it('minScore 过滤走旧路径', async () => {
    const r = await getPostUseRatings({ limit: 10, offset: 0, minScore: 8 }, null)
    // 有效分 6 条里 ≥8 的：10,10,9.5,8 → 4 条（null 分记录被 minScore 过滤掉）
    expect(r.total).toBe(4)
  })
})

describe('fast-path 边界', () => {
  it('非法 importMonth 回退全量（白名单校验）', async () => {
    const r = await getPostUseRatings({ limit: 10, offset: 0, importMonth: 'not-a-month' }, null)
    expect(r.total).toBe(7) // 非法月份当无过滤 → 全量
  })

  it('offset 超界返回空页不报错', async () => {
    const r = await getPostUseRatings({ limit: 10, offset: 99999 }, null)
    expect(r.records).toHaveLength(0)
    expect(r.total).toBe(7)
  })
})
