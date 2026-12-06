import { describe, expect, it } from 'vitest'
import { formatLocalDate, formatLocalDateTime, formatLocalDateTimeSec, localDateToday } from './dateTimeDisplay.js'

/**
 * 12-06 时区审计守卫：UTC 串消费端禁止 slice 直截。
 * 期望值在测试内用同一 Date 的本地时间计算——断言「本地时区转换」行为本身，跨时区健壮。
 */

describe('dateTimeDisplay 本地时区格式化', () => {
  const iso = '2026-12-06T18:26:00.000Z'

  it('formatLocalDateTime：本地时区 YYYY-MM-DD HH:mm', () => {
    const d = new Date(iso)
    const pad = (n) => String(n).padStart(2, '0')
    const expected = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    expect(formatLocalDateTime(iso)).toBe(expected)
    // 与输入 UTC 串的前 16 位不同（非 UTC 环境下），证明做了时区转换而非直截
    expect(formatLocalDateTime(iso)).not.toBe(iso.slice(0, 16).replace('T', ' '))
  })

  it('formatLocalDateTimeSec：本地时区 YYYY-MM-DD HH:mm:ss', () => {
    const d = new Date(iso)
    const pad = (n) => String(n).padStart(2, '0')
    const expected = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    expect(formatLocalDateTimeSec(iso)).toBe(expected)
  })

  it('formatLocalDate：本地时区 YYYY-MM-DD', () => {
    const d = new Date(iso)
    const pad = (n) => String(n).padStart(2, '0')
    expect(formatLocalDate(iso)).toBe(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
  })

  it('空值/无效串返空串（不造假）', () => {
    expect(formatLocalDateTime(null)).toBe('')
    expect(formatLocalDateTime(undefined)).toBe('')
    expect(formatLocalDateTime('')).toBe('')
    expect(formatLocalDateTime('不是时间')).toBe('')
    expect(formatLocalDateTimeSec(null)).toBe('')
    expect(formatLocalDate(null)).toBe('')
  })

  it('localDateToday：返回本地今天 YYYY-MM-DD（禁 toISOString 直截写库）', () => {
    const today = localDateToday()
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    expect(today).toBe(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
  })
})
