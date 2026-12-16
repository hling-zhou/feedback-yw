import { readFileSync, readdirSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * JSDoc 行内嵌块级 tag 守卫（12-12 @deprecated 截断考古产物，12-15 用户拍板「追到底」落地；
 * 12-15 同日二拍：归因修正——违规写法在前，TS 静默失败在后；锚定面从 @deprecated 实例
 * 扩为块级 tag 形态）。
 *
 * 归因（12-15 用户澄清）：**行内嵌块级 tag 本身不合 JSDoc 规范**——块级 tag
 * （@deprecated/@example/@see 等）须顶行，行内只允许 {@link} 类花括号行内 tag。
 * 该违规写法触发 TS 解析器静默失败：该行之后同 typedef 的所有 @property 注册被
 * 吞掉且不报错——静默形态比报错危险（潜伏数月无人察觉）。TS 的失败形态是上游行为，
 * 本项目修不了；**项目层面按写法规范禁**——废弃语义一律用文字「已废弃（原因）」，
 * 块级 tag 一律顶行。
 *
 * 由来（实例）：src/lib/types.js :53-55 曾用 `@property {string} [x] - @deprecated …`
 * 形态标注废弃字段，吞掉 :56 起十几个字段（establishedAction/actionId/ticketTodo/…）
 * 的类型注册，拼错/缺失在 typecheck 全隐身；直到 12-12 establishedActionMode
 * 三层落库时 7 条「属性不存在」报错反常（新增行本身合法）才暴露；根修（内联改
 * 「已废弃（…）」中文措辞）后全仓 typecheck 3566→3117 净消 449 条历史错误、28 文件清零。
 *
 * 扫描口径（12-15 用户 pattern 扩面）：锚 @property/@param/@returns 属性行，行内出现
 * 「空白 + @word」的裸块级 tag 即红——枚举 tag 集合难穷尽，按规范形态判（块级 tag
 * 不得行内出现），挡住「换个 tag 嵌」的绕行面；{@link}/{@code} 花括号行内 tag 是
 * 合法形态不报；行首整行 @deprecated（合法用法）无属性行主锚不报。
 *
 * 红绿证明：红证① = HEAD 历史 blob（types.js 截断三行原文，必须报 3 处）；红证② =
 * @example 行内嵌（证伪实例防守，非 @deprecated 的违规形态也抓）；绿证 = 全域扫描
 * 零命中 + 三种合法形态（整行标注/中文「已废弃」/{@link}）不报。
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const SRC_DIRS = [join(ROOT, 'src'), join(ROOT, 'server')]

/** @param {string} dir @returns {string[]} */
function listJsFiles(dir) {
  /** @type {string[]} */
  const out = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'data' || name === 'dist') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      out.push(...listJsFiles(p))
    } else if ((name.endsWith('.js') || name.endsWith('.jsx') || name.endsWith('.mjs')) && !name.includes('.test.')) {
      out.push(p)
    }
  }
  return out
}

/**
 * 扫描 JSDoc 属性行描述段内的行内块级 tag（12-15 二拍：实测收敛后的真截断锚定面）。
 *
 * 探针矩阵定性（tsc 7.0.2 实测，全仓 51 处存量扫描件驱动）：
 * - `@property … - @deprecated …`（描述段内块级 tag）→ **真截断**：该行后同 typedef
 *   全部属性注册被吞（b/c/d/e/f 全死），且无任何报错——types.js :53-55 实例；
 * - `@param … - @deprecated use a`（参数描述段内嵌）→ **不截断**（实测）：3 参数
 *   全注册、类型检查全活——截断是 @property/typedef 族特有；
 * - `@property … @property …`（压行多 tag）→ 不截断：b/c/d/e/f 全活，TS 7.0.2
 *   对同行后续 tag 照常注册——仅排版风格不合 JSDoc 规范，无类型危害，不拦截；
 * - `@param … @param … @returns …`（压行）→ 不截断，函数参数检查全活。
 *
 * 因此本守卫只锚「描述段内出现裸块级 tag」形态：主 tag（@property/@param/@returns）
 * 之后的内容里，凡「空白 + @word」（非 {@…} 花括号行内 tag）且不紧跟主 tag 的
 * 第二个主 tag（压行形态），即真截断触发形态——出现即红。@param 虽实测不截断，
 * 但同形态一并拦（写法规范单源 + 防上游行为变化，成本低收益高）。
 * @param {string} text
 * @returns {{ file: string, line: number, text: string }[]}
 */
export function findInlineDeprecatedTags(text, file = '<probe>') {
  /** @type {{ file: string, line: number, text: string }[]} */
  const findings = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    // JSDoc 属性行主锚：@property/@param/@returns 在行内出现
    const propTag = line.match(/@(?:property|param|returns)\b/)
    if (!propTag?.index) continue
    // 主 tag 之后的行内内容
    let tail = line.slice(propTag.index + propTag[0].length)
    // 排除压行形态：紧贴主 tag 的后续主 tag（@property/@param/@returns，含其前导类型标注）——
    // TS 7.0.2 实测该形态不截断，属性照常注册（全仓 51 处存量属此类，零类型危害）
    tail = tail.replace(/\s*@(?:property|param|returns)\b[^@]*?/g, (s) => (s.includes('@') ? ' '.repeat(s.length) : s))
    // 剩余内容里的「空白 + @word」= 描述段内裸块级 tag（真截断形态）；
    // {@link} 类花括号行内 tag（规范内合法）排除：@ 后紧跟 { 不算
    const inlineBlockTag = /(\s)@(\w+)(?!\{)/.exec(tail)
    if (!inlineBlockTag) continue
    findings.push({ file, line: i + 1, text: line.trim() })
  }
  return findings
}

describe('JSDoc 行内嵌块级 tag 守卫（12-12 考古 / 12-15 拍板追到底 + 二拍扩面）', () => {
  it('扫描器自检：违规形态报、合法形态不报（防恒绿假守卫）', () => {
    // 红形态①：@property 行内嵌 @deprecated —— types.js 截断实例
    const buggy = [
      '/**',
      ' * @typedef {Object} T',
      ' * @property {string} [a] - ok',
      ' * @property {string} [b] - @deprecated use c',
      ' * @property {string} [c] - ok',
      ' */',
    ].join('\n')
    expect(findInlineDeprecatedTags(buggy)).toHaveLength(1)
    expect(findInlineDeprecatedTags(buggy)[0].text).toContain('@deprecated use c')

    // 红形态②：非 @deprecated 的块级 tag 行内嵌（12-15 二拍扩面——实例防守挡不住的绕行面）
    const buggyExample = ' * @property {string} [b] - @example foo()'
    expect(findInlineDeprecatedTags(buggyExample)).toHaveLength(1)

    // 合法形态 1：行首整行 @deprecated（独立标注，块级 tag 顶行 = 规范形态）
    const legalWholeLine = [
      '/** @deprecated 使用新函数 */',
      'function old() {}',
    ].join('\n')
    expect(findInlineDeprecatedTags(legalWholeLine)).toEqual([])

    // 合法形态 2：@property 行内用中文「已废弃」文字（types.js 修复后形态）
    const legalChinese = ' * @property {string} [x] - 已废弃（人工复核根因，停止写入）'
    expect(findInlineDeprecatedTags(legalChinese)).toEqual([])

    // 合法形态 3：{@link} 花括号行内 tag（JSDoc 规范内合法的行内 tag，不报）
    const legalLink = ' * @property {string} [x] - 已废弃，替代见 {@link newFunc}'
    expect(findInlineDeprecatedTags(legalLink)).toEqual([])

    // 合法形态 4：@deprecated 在 @property 之前的行序（首个 tag 定行性质，非行内嵌）
    const legalOrder = ' * @deprecated 前一行标注 + @property {string} [x]'
    expect(findInlineDeprecatedTags(legalOrder)).toEqual([])

    // 合法形态 5（12-15 二拍探针定性）：压行多主 tag——TS 7.0.2 实测不截断、
    // 属性照常注册，全仓 51 处存量（排版风格），守卫不拦
    const legalMultiTag = [
      ' * @param {string} a @param {string} b @returns {string}',
      ' * @property {string} [a] @property {string} [b]',
    ].join('\n')
    expect(findInlineDeprecatedTags(legalMultiTag)).toEqual([])

    // 合法形态 6：类型标注花括号内的 @（如 JSDoc 联合类型），非块级 tag
    const legalBrace = ' * @property {{a?: string}} [x] - 结构类型'
    expect(findInlineDeprecatedTags(legalBrace)).toEqual([])
  })

  it('历史 bug 形态注入（types.js 截断三行原文）→ 红', () => {
    // 历史 bug 样本固定取修复提交 5ca2282（12-15）的父版本——修复后 HEAD 已无违规写法，
    // 读 HEAD 会得到 0 命中（12-16 修 CI 时更正；固定 SHA 红证与 deadHookBindingGuard c5e92f3 同例）
    const blob = execFileSync('git', ['show', '5ca2282^:src/lib/types.js'], {
      cwd: ROOT,
      encoding: 'utf-8',
    })
    const hits = findInlineDeprecatedTags(blob, 'src/lib/types.js(5ca2282^)')
    expect(hits).toHaveLength(3)
    expect(hits[0].text).toContain('manualReviewRootCause')
    expect(hits.every((h) => h.text.includes('@deprecated'))).toBe(true)
  })

  it('src/ + server/ 全域无行内嵌块级 tag（违规写法回潮即红）', () => {
    /** @type {string[]} */
    const violations = []
    for (const dir of SRC_DIRS) {
      for (const file of listJsFiles(dir)) {
        const rel = relative(ROOT, file)
        const findings = findInlineDeprecatedTags(readFileSync(file, 'utf-8'), rel)
        violations.push(...findings.map((f) => `${f.file}:${f.line} ${f.text}`))
      }
    }
    expect(
      violations,
      'JSDoc @property/@param/@returns 行内禁嵌块级 tag（@deprecated/@example 等）——行内嵌块级 tag 不合 JSDoc 规范（块级 tag 须顶行），且该违规写法触发 TS 静默截断：该行后同 typedef 全部属性注册被吞掉且不报错，typecheck 对这些字段失明。废弃语义改用行内文字「已废弃（原因）」，块级 tag 提为顶行。',
    ).toEqual([])
  })
})
