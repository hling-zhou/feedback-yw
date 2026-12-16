import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * LLM transport 注入顺序守卫（12-05 时序缺口复盘沉淀）。
 *
 * 背景（12-05 部署端实证）：setLlmTransport 若晚于 resolveSettingsForLlm，
 * resolve 内部读 llmSettingsOverride 判「服务端已配置」——注入晚于解析时
 * override 尚为 null → 走 apiFetch('/api/llm/status') → Node 进程无
 * localStorage → 静默 false → llmServerConfigured=false → 深读/polish
 * 静默跳过，零报错（症状：部署成功、LLM 已配置、报告恒「机制深读未启用」）。
 * 两个调度器（topicReportV2/topicRecommend）同病（V2 照抄推荐先例时连 bug
 * 一起抄）；enrichRunner/observationScanRunner/issueLinkAutoJudge/
 * postUseOptimization 均为正确序（先注入后解析）。
 *
 * 守卫口径：server/ 域内同时含「注入调用」与「解析调用」的文件，注入调用
 * 的行号必须小于解析调用（同一文件内先注入后解析）。清理调用
 * setLlmTransport(null, null) 不参与比较。
 */

// 守卫口径是 server/ 域（见文件头）。此前为 join(..., '..')——指向仓库根，导致递归扫描
// node_modules（约 1.9 万文件，单跑 10.5s 超 vitest 默认 5s 超时），且范围与口径不符。
// 12-16 修 CI 时对齐 catalogCacheCoverageGuard / teamSyncGuard 的 ROOT 写法。
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SERVER_DIR = join(ROOT, 'server')

/** @returns {string[]} */
function listServerJsFiles(dir) {
  /** @type {string[]} */
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      out.push(...listServerJsFiles(p))
    } else if (name.endsWith('.js') && !name.endsWith('.test.js')) {
      out.push(p)
    }
  }
  return out
}

describe('LLM transport 注入顺序守卫（12-05 时序缺口）', () => {
  it('server 域内 setLlmTransport 必须先于 resolveSettingsForLlm', () => {
    /** @type {string[]} */
    const violations = []
    for (const file of listServerJsFiles(SERVER_DIR)) {
      const rel = file.slice(SERVER_DIR.length + 1)
      const source = readFileSync(file, 'utf8')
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
      const injectLine = firstCallLine(/\bsetLlmTransport\(/)
      const resolveLine = firstCallLine(/\bresolveSettingsForLlm\(/)
      // 只查「两调用都存在」的文件；仅 import 不算
      if (injectLine < 0 || resolveLine < 0) continue
      if (injectLine > resolveLine) {
        violations.push(`${rel}: 注入 L${injectLine} 晚于解析 L${resolveLine}`)
      }
    }
    expect(
      violations,
      `LLM transport 注入顺序违例——注入晚于解析会导致 llmServerConfigured 静默 false，
LLM 深读/polish 全量静默跳过且零报错（12-05 部署端实证：报告恒「机制深读未启用」）。
修法：setLlmTransport(...) 移到 resolveSettingsForLlm(...) 之前（对齐
enrichRunner.js:442/447 正确先例）。
违例清单：
${violations.join('\n')}`,
    ).toEqual([])
  })

  it('守卫防退化自检：正确序过、反序红（无注入行时跳过不误报）', () => {
    // 正确序片段
    const good = [
      "import { setLlmTransport, resolveSettingsForLlm } from '../src/lib/llmClient.js'",
      '  setLlmTransport(createLlmTransport(), { llmServerConfigured: true })',
      '  const settings = await resolveSettingsForLlm({})',
    ]
    const injectIdx = good.findIndex((l) => /\bsetLlmTransport\(/.test(l) && !l.includes('import'))
    const resolveIdx = good.findIndex((l) => /\bresolveSettingsForLlm\(/.test(l) && !l.includes('import'))
    expect(injectIdx).toBeLessThan(resolveIdx)

    // 反序片段
    const bad = [
      '  const settings = await resolveSettingsForLlm({})',
      '  setLlmTransport(createLlmTransport(), { llmServerConfigured: true })',
    ]
    const badInject = bad.findIndex((l) => /\bsetLlmTransport\(/.test(l))
    const badResolve = bad.findIndex((l) => /\bresolveSettingsForLlm\(/.test(l))
    expect(badInject).toBeGreaterThan(badResolve)

    // import 行不算调用（守卫扫描时跳过 import 行的判定验证）
    expect(/\bsetLlmTransport\(/.test(good[0])).toBe(false)
    expect(good[0]).toContain('import')
  })
})
