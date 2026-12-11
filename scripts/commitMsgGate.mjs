#!/usr/bin/env node
// commit 消息闸门（12-12 立项）——02-Git提交约定.md「commit 消息标准形态」的机械化执行。
//
// 拦截四类历史失误形态（09218ba amend 复盘产物，先例 b7a5688）：
//   1. 纯【】开头格式：whats-new 的 SUBJECT_RE 只认 Conventional 前缀，纯【】提交
//      在 parseConventionalSubject 即 null——静默不收录更新动态（overrides 救不了解析失败）。
//   2. Conventional 但零【】标签：中文规范至少一个标签（用户拍板混排标准形态）。
//   3. body 超 8 行（空行也数）：commit-cn 字数指标。
//   4. 每行超 72 码点。
//   5. type 命中收录集（feat/fix）但收录链实测失败（node import commitToWhatsNewItem
//      断言非 null）——标题声称会被收录的提交，收录断言必须实测过闸。
//
// 用法：commit-msg hook 传消息文件路径（argv[2]）；直接运行无参数时打样例自检。
// 守卫测试 scripts/commitMsgGate.test.mjs 红绿自证（hook 侧仅薄壳）。
//
// 豁免通道（与 pre-commit 的 HARNESS_SKIP_PRE_COMMIT 同构）：
//   1. 环境变量 HARNESS_SKIP_COMMIT_MSG=1（紧急逃生门，正常流程禁用）；
//   2. 消息带 Changelog: skip 或 Changelog: hidden trailer（维护性质提交，断言
//      「不收录」是预期行为，非收录失败）；
//   3. type 为 chore/docs/test/ci/build/style/revert——天然不收录，不误伤仓库
//      历史惯性（如 docs(conventions) 登记提交）。

import { readFileSync } from 'node:fs'
import { commitToWhatsNewItem, SCOPE_TO_MODULE } from '../src/domain/whatsNewFeed.js'

const SUBJECT_TYPE_RE = /^(?<type>feat|fix|perf|refactor|chore|docs|test|ci|build|style|revert)(\((?<scope>[^)]+)\))?!?:\s*(?<title>.+)$/i

/** 解析整条消息 → { subject, bodyLines } */
export function parseCommitMessage(raw) {
  const text = String(raw ?? '')
  const firstLineEnd = text.indexOf('\n')
  const subject = (firstLineEnd === -1 ? text : text.slice(0, firstLineEnd)).trim()
  // body 保留原始行结构（含 subject 后分隔空行——commit-cn 口径「空行也数」）；
  // 仅剥尾随换行/尾随空行——那是 heredoc/文件格式产物，不是内容行（git cleanup 也会剥）
  const body = firstLineEnd === -1 ? '' : text.slice(firstLineEnd + 1).replace(/[\s\n]+$/, '')
  const bodyLines = body ? body.split('\n') : []
  return { subject, bodyLines }
}

/** 【】标签提取：subject 里所有 【…】 片段 */
export function extractLabels(subject) {
  return [...String(subject ?? '').matchAll(/【([^【】]+)】/g)].map((m) => m[1])
}

/** 收录豁免判定：trailer 形态 + type 天然不收录集 */
export function isCollectExempt(subject, body) {
  const lines = String(body ?? '').split('\n')
  for (const line of lines) {
    if (/^\s*Changelog:\s*(skip|hidden)\s*$/i.test(line)) return true
  }
  const m = SUBJECT_TYPE_RE.exec(String(subject ?? ''))
  if (m?.groups) {
    const t = m.groups.type.toLowerCase()
    if (['chore', 'docs', 'test', 'ci', 'build', 'style', 'revert'].includes(t)) return true
  }
  return false
}

/**
 * 闸门主函数：返回 { ok, violations }
 * @param {string} raw 整条 commit 消息
 * @param {{ collectFn?: typeof commitToWhatsNewItem, now?: string }} [options]
 *   collectFn 可注入（测试用；默认真实收录链）
 */
export function runCommitMsgGate(raw, options = {}) {
  const collectFn = options.collectFn ?? commitToWhatsNewItem
  const { subject, bodyLines } = parseCommitMessage(raw)

  /** @type {string[]} */
  const violations = []

  // 规则 1：必须 Conventional 前缀（纯【】开头 = whats-new 收录死路）
  const m = SUBJECT_TYPE_RE.exec(subject)
  if (!m?.groups) {
    violations.push(`[格式] 标题缺 Conventional 前缀（纯【】开头是 whats-new 收录死路——SUBJECT_RE 只认 type(scope): 形态）。标准形态参考 02 文档：fix(workbench): 【洞察工作台】【性能优化】说明`)
  }

  // 规则 2：至少一个【】标签（双标签先功能后类型）
  const labels = extractLabels(subject)
  if (labels.length === 0) {
    violations.push('[格式] 标题零【】标签——commit-cn 至少一个（【功能】/【类型】），双标签先功能后类型')
  }

  // 规则 3：标题整行 ≤72 码点
  if (codePointsOf(subject) > 72) {
    violations.push(`[字数] 标题整行 ${codePointsOf(subject)} 码点 > 72`)
  }

  // 觞则 4：标题【】后正文 ≤40 字
  const lastLabelEnd = subject.lastIndexOf('】')
  if (lastLabelEnd !== -1) {
    const afterLabels = subject.slice(lastLabelEnd + 1).trim()
    if (codePointsOf(afterLabels) > 40) {
      violations.push(`[字数] 标题标签后 ${codePointsOf(afterLabels)} 字 > 40`)
    }
  }

  // 规则 5：body ≤8 行（空行也数）+ 每行 ≤72
  if (bodyLines.length > 8) {
    violations.push(`[字数] body ${bodyLines.length} 行 > 8（空行也数）`)
  }
  const longLine = bodyLines.findIndex((l) => codePointsOf(l) > 72)
  if (longLine !== -1) {
    violations.push(`[字数] body 第 ${longLine + 1} 行 ${codePointsOf(bodyLines[longLine])} 码点 > 72`)
  }

  // 规则 6：收录断言实测——type 命中收录集且无豁免 → commitToWhatsNewItem 必须 非 null
  if (m?.groups) {
    const type = m.groups.type.toLowerCase()
    const scope = String(m.groups.scope || '').trim().toLowerCase()
    const collectedType = ['feat', 'fix'].includes(type) ? type : null
    if (collectedType && !isCollectExempt(subject, bodyLines.join('\n'))) {
      const item = collectFn({ hash: 'gate-check', subject, date: options.now ?? new Date().toISOString().slice(0, 10), body: bodyLines.join('\n') })
      if (!item) {
        violations.push(`[收录] type=${type} 命中收录集但 commitToWhatsNewItem 实测返回 null——该提交将不进更新动态。若属维护性质，加 Changelog: skip trailer；若 scope 映射缺失，登记 SCOPE_TO_MODULE`)
      } else {
        // scope 登记断言：scope 存在但不是 SCOPE_TO_MODULE 的键 = 未登记（会落到
        // modulesFromScope 的 other 兜底）。注意 whats-new/whatsnew 本身合法登记为
        // 'other'——判定依据是「键存在性」而非映射值（9db9bfa 先例）。
        if (scope && !Object.prototype.hasOwnProperty.call(SCOPE_TO_MODULE, scope)) {
          violations.push(`[收录] scope="${scope}" 未登记 SCOPE_TO_MODULE（module 归 other 兜底）——请登记映射表或换 workbench 等已登记 scope`)
        }
      }
    }
  }

  return { ok: violations.length === 0, violations }
}

function codePointsOf(s) {
  return [...String(s)].length
}

// ── CLI 入口（commit-msg hook 调用）────────────────────────────
// 兼容 hook 形态：node scripts/commitMsgGate.mjs <msgfile>
if (process.argv[1] && process.argv[1].endsWith('commitMsgGate.mjs')) {
  if (process.env.HARNESS_SKIP_COMMIT_MSG) {
    console.error('[commit-msg] HARNESS_SKIP_COMMIT_MSG set, skip gates')
    process.exit(0)
  }
  const msgFile = process.argv[2]
  if (!msgFile) {
    console.error('usage: commitMsgGate.mjs <msgfile>')
    process.exit(1)
  }
  let raw
  try {
    raw = readFileSync(msgFile, 'utf-8')
  } catch (err) {
    console.error(`[commit-msg] cannot read ${msgFile}: ${err?.message ?? err}`)
    process.exit(1)
  }
  const { ok, violations } = runCommitMsgGate(raw)
  if (!ok) {
    console.error('[commit-msg] ✖ commit 消息闸门未过：')
    for (const v of violations) console.error(`  ${v}`)
    console.error('标准形态参考 02-Git提交约定.md（先例 09218ba）：fix(workbench): 【洞察工作台】【性能优化】说明')
    console.error('逃生门：HARNESS_SKIP_COMMIT_MSG=1（紧急情况才用）')
    process.exit(1)
  }
  console.error('[commit-msg] 消息闸门 pass ✓')
  process.exit(0)
}
