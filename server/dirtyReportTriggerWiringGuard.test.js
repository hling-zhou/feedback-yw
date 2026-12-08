import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 竞对保障提醒邮件触发器接线守卫（12-08 排障沉淀）。
 *
 * 背景：dirtyDataEmailIngestion 的「落库成功即发」设计为经 setDirtyReportTrigger
 * 注入 dirtyDataReportScheduler.maybeSendDirtyReportAfterIngestion（循环依赖防火墙：
 * 拉取模块不 import 报告模块）。但接线动作本身写漏——setDirtyReportTrigger 全仓
 * 只有定义和测试调用，生产入口 index.js 从未注入，导致拉取/导入成功后提醒邮件
 * 永远不触发，且零报错（症状：12-08 用户实测「落库成功即发」与「发送测试」
 * 均未发出，收件人/抄送人均未收到）。
 *
 * 守卫口径：生产入口 server/index.js 必须同时满足——
 *   ① import setDirtyReportTrigger（自 dirtyDataEmailIngestion）；
 *   ② import maybeSendDirtyReportAfterIngestion（自 dirtyDataReportScheduler）；
 *   ③ 生产代码中存在接线调用 setDirtyReportTrigger(maybeSendDirtyReportAfterIngestion)。
 * 红绿自证：删除接线行 → ③ 不满足 → 红；恢复 → 绿。
 */

const SERVER_DIR = dirname(fileURLToPath(import.meta.url))
const INDEX_PATH = join(SERVER_DIR, 'index.js')

describe('竞对保障提醒邮件触发器接线守卫（12-08 接线缺失复盘）', () => {
  const source = readFileSync(INDEX_PATH, 'utf8')

  it('index.js 必须导入 setDirtyReportTrigger 与 maybeSendDirtyReportAfterIngestion', () => {
    expect(source).toMatch(/import\s*\{[^}]*setDirtyReportTrigger[^}]*\}\s*from\s*['"]\.\/dirtyDataEmailIngestion\.js['"]/)
    expect(source).toMatch(/import\s*\{[^}]*maybeSendDirtyReportAfterIngestion[^}]*\}\s*from\s*['"]\.\/dirtyDataReportScheduler\.js['"]/)
  })

  it('index.js 生产代码必须完成接线调用（拉取模块 ← 报告触发器）', () => {
    // 红绿证明发现：纯正则会匹配到被注释掉的接线（RED-GREEN-PROOF 实测），
    // 必须按非注释行扫描——注释接线不算接线。
    const lines = source.split('\n')
    const wired = lines.some((line) => {
      const t = line.trim()
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return false
      return /setDirtyReportTrigger\s*\(\s*maybeSendDirtyReportAfterIngestion\s*\)/.test(line)
    })
    expect(wired).toBe(true)
  })

  it('接线必须先于 startDirtyDataEmailScheduler 调度启动（防启动竞态丢首帧）', () => {
    const lines = source.split('\n')
    /** @param {RegExp} re @returns {number} */
    const firstCallLine = (re) => {
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i]
        if (line.trim().startsWith('//') || line.trim().startsWith('*')) continue
        if (re.test(line)) return i + 1
      }
      return -1
    }
    const wireLine = firstCallLine(/\bsetDirtyReportTrigger\s*\(/)
    const schedLine = firstCallLine(/\bstartDirtyDataEmailScheduler\s*\(/)
    expect(wireLine).toBeGreaterThan(0)
    expect(schedLine).toBeGreaterThan(0)
    expect(wireLine).toBeLessThan(schedLine)
  })
})
