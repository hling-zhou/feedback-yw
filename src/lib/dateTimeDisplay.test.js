import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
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
    // 与输入 UTC 串的前 16 位不同，证明做了时区转换而非直截。
    // 仅非 UTC 环境有区分力：UTC 环境下正确实现与「直截」输出本就相同（CI 机器时区为 UTC），
    // 该环境下改由下方 formatLocalDateTime：显式偏移时区 用例覆盖。
    const offsetMin = new Date(iso).getTimezoneOffset()
    if (offsetMin !== 0) {
      expect(formatLocalDateTime(iso)).not.toBe(iso.slice(0, 16).replace('T', ' '))
    }
  })

  it('formatLocalDateTime：显式偏移时区下与直截不同（任何机器时区下均成立）', () => {
    // 不依赖机器时区：在子进程里以固定偏移时区调用真实函数，杜绝 toISOString 直截。
    // Node 仅在启动时读取 TZ，故无法在当前进程内切换时区。
    // 2026-12-06T18:26Z 在 +08:00 为 12-07 02:26（跨日）；直截 UTC 会错误地得到 12-06 18:26。
    const moduleUrl = new URL('./dateTimeDisplay.js', import.meta.url).href
    const out = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `import { formatLocalDateTime } from ${JSON.stringify(moduleUrl)}; process.stdout.write(formatLocalDateTime(${JSON.stringify(iso)}))`],
      { env: { ...process.env, TZ: 'Asia/Shanghai' }, encoding: 'utf-8' },
    )
    expect(out).toBe('2026-12-07 02:26')
    expect(out).not.toBe(iso.slice(0, 16).replace('T', ' '))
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
