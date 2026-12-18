import { describe, expect, it } from 'vitest'
import {
  OBSERVATION_KEYWORDS_MAX_ITEMS,
  OBSERVATION_KEYWORD_MAX_LENGTH,
  formatObservationLastSeen,
  normalizeObservationPayload,
  validateObservationKeywords,
} from './observationIssue.js'

describe('validateObservationKeywords（三入口共用，与 schema 上限同源）', () => {
  it('accepts empty, normal and boundary values', async () => {
    await expect(validateObservationKeywords(null, [])).resolves.toBeUndefined()
    await expect(validateObservationKeywords(null, undefined)).resolves.toBeUndefined()
    await expect(validateObservationKeywords(null, ['退订', '取消入口'])).resolves.toBeUndefined()
    // 边界：恰好 20 个、恰好 32 字
    const maxList = Array.from({ length: OBSERVATION_KEYWORDS_MAX_ITEMS }, (_, i) => `k${i}`)
    await expect(validateObservationKeywords(null, maxList)).resolves.toBeUndefined()
    const maxLen = '字'.repeat(OBSERVATION_KEYWORD_MAX_LENGTH)
    await expect(validateObservationKeywords(null, [maxLen])).resolves.toBeUndefined()
  })

  it('rejects more than 20 keywords', async () => {
    const tooMany = Array.from({ length: OBSERVATION_KEYWORDS_MAX_ITEMS + 1 }, (_, i) => `k${i}`)
    await expect(validateObservationKeywords(null, tooMany)).rejects.toThrow(/最多 20 个/)
  })

  it('rejects a single keyword longer than 32 chars', async () => {
    const tooLong = '字'.repeat(OBSERVATION_KEYWORD_MAX_LENGTH + 1)
    await expect(validateObservationKeywords(null, ['正常词', tooLong])).rejects.toThrow(/不能超过 32 字/)
  })

  it('trims before measuring length (leading/trailing spaces do not count)', async () => {
    const padded = `  ${'字'.repeat(OBSERVATION_KEYWORD_MAX_LENGTH)}  `
    await expect(validateObservationKeywords(null, [padded])).resolves.toBeUndefined()
  })
})

describe('normalizeObservationPayload keywords', () => {
  it('trims, drops empties, dedupes are NOT applied (same word kept twice)', () => {
    // 记录现状：归一化只 trim + 去空，不去重——重复词由人工控制
    const out = normalizeObservationPayload({ keywords: ['  退订  ', '', '退订', null] })
    expect(out.keywords).toEqual(['退订', '退订'])
  })

  it('keeps empty array as [] (not undefined) — front-end consumers use (keywords || [])', () => {
    expect(normalizeObservationPayload({ keywords: [] }).keywords).toEqual([])
    expect(normalizeObservationPayload({}).keywords).toBeUndefined()
  })
})

describe('formatObservationLastSeen（最近出现 = 数据周期 YYYY-MM，2026-12-17 口径）', () => {
  it('YYYY-MM 原样返回，不经 Date 解析（避免 UTC 月初在西时区退到上月末）', () => {
    expect(formatObservationLastSeen('2026-07')).toBe('2026-07')
    expect(formatObservationLastSeen('2026-01')).toBe('2026-01')
    expect(formatObservationLastSeen(' 2026-12 ')).toBe('2026-12')
  })

  it('迁移前的 ISO 时刻兜底到月份；空值不造假', () => {
    expect(formatObservationLastSeen('2026-11-01T11:09:56.651Z')).toBe('2026-11')
    expect(formatObservationLastSeen('2026-12-31')).toBe('2026-12')
    expect(formatObservationLastSeen('')).toBe('')
    expect(formatObservationLastSeen(null)).toBe('')
    expect(formatObservationLastSeen(undefined)).toBe('')
  })

  it('无法识别的形态原样返回（不静默吞成空串，便于肉眼发现脏数据）', () => {
    expect(formatObservationLastSeen('2026/09')).toBe('2026/09')
  })
})
