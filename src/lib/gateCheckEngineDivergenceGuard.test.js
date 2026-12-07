/* 门禁引擎分歧判定守卫 —— 防回潮：误归属失败按 producerHits=0 占比二分定性。
 *
 * 背景（2026-11-23 ~ 12-07 三周实证，见 .workbuddy/memory/automations/ 下 457942f5 任务记忆）：
 * 云专线误归属失败中 88%~90% 的工单，Producer 指派家族在门禁 80 字截断文本中 0 命中
 * ——属 Producer 引擎标注口径（完整文本+自适应权重）与门禁（截断文本+纯词计数）的
 * 系统性分歧；curated 正则补词/收窄经两轮证伪实验均为虚假达标（11-30：noMatch 37→165；
 * 12-07：反向补词带偏 11 条正确工单）。据此拍板（2026-12-07）：门禁对这类失败改判
 * "引擎口径分歧"（fixHint=escalate_engine），不再误导每周自动化去收窄正则。
 *
 * 本守卫锁定三条行为契约（红绿自证）：
 *   A 引擎分歧主导（producerHits=0 占比 ≥ GATE_ENGINE_DIV_SHARE，默认 80%）：
 *     failure 定性 fixHint=escalate_engine + reason=engine_divergence + 结构化
 *     engineDivergence 诊断字段；且该检查仍 FAIL、退出码仍 2（红灯不许变绿——
 *     反虚假达标的前提：改的是失败定性，不是失败本身）。
 *   B 可见误归属主导（占比 < 阈值）：维持 fixHint=restrict_term 既有行为不回归。
 *   C Fixer 收到 escalate_engine：只标 needs_human 升级（changelog 落"引擎口径分歧"），
 *     不写任何 override（overrides 落盘为空对象）。
 *
 * 实现方式：spawn 真实 scripts/gate-check.cjs / fix-classification.cjs 子进程，
 * fixture 全部写进 os.tmpdir() 临时目录，不读写仓库 dist/ 与 scripts/taxonomy-overrides.json。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const GATE = path.join(ROOT, 'scripts', 'gate-check.cjs')
const FIXER = path.join(ROOT, 'scripts', 'fix-classification.cjs')
const PRODUCT = '测试产品X'

const TAX_FAMILIES = [
  { key: 'alpha', name: '家族甲', re: 'alpha词|阿法问题' },
  { key: 'beta', name: '家族乙', re: '贝塔词|网络异常|连接失败|响应超时' },
  { key: 'gamma', name: '家族丙', re: '伽马词' },
]

/* 行构造器：门禁打分为"命中词条数"纯计数（每词条至多计 1），按命中差构造各形态 */
const agreeRow = i => ({ id: `AGREE-${i}`, text: 'alpha词与阿法问题同时出现，需要处理', status: 'classified', fam: 'alpha', sub: null })
/** 引擎分歧型误归属：Producer 指 alpha，文本只含 beta 词（beta=2 / alpha=0 → producerHits=0） */
const blindRow = i => ({ id: `BLIND-${i}`, text: '贝塔词导致网络异常，业务受影响', status: 'classified', fam: 'alpha', sub: null })
/** 可见型误归属：alpha=1 / beta=4 → 门禁 top-1 领先 ≥2，Producer 命中可见（producerHits=1） */
const visibleRow = i => ({ id: `VIS-${i}`, text: 'alpha词虽有出现，但贝塔词、网络异常、连接失败、响应超时同时命中更多', status: 'classified', fam: 'alpha', sub: null })
/** 门禁无匹配：全家族 0 命中 → noMatch（不计误归属） */
const noMatchRow = i => ({ id: `NM-${i}`, text: '完全无关的普通描述内容，无任何家族词', status: 'classified', fam: 'gamma', sub: null })

const tmpDirs = []
function buildFixture(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-divergence-guard-'))
  tmpDirs.push(dir)
  const T = rows.length
  const results = {
    dataMeta: {
      sheets: [
        { sheet: '投诉-2026-11', src: '投诉', month: '2026-11', rows: Math.ceil(T / 2) },
        { sheet: '咨询-2026-12', src: '咨询', month: '2026-12', rows: Math.floor(T / 2) },
      ],
      rows: T,
      months: ['2026-11', '2026-12'],
      srcs: ['投诉', '咨询'],
      missingId: 0,
      missingProd: 0,
    },
    products: [{ p: PRODUCT, T, unclassified: 0, pending: 0 }],
  }
  const evidence = [{ p: PRODUCT, rows }]
  const tax = [{ p: PRODUCT, families: TAX_FAMILIES }]
  const resultsPath = path.join(dir, 'pipeline-results.json')
  const evidPath = path.join(dir, 'evidence-rows.json')
  const taxPath = path.join(dir, 'taxonomy-current.json')
  fs.writeFileSync(resultsPath, JSON.stringify(results))
  fs.writeFileSync(evidPath, JSON.stringify(evidence))
  fs.writeFileSync(taxPath, JSON.stringify(tax))
  return { dir, resultsPath, evidPath, taxPath }
}

/** 子进程环境剔除 GATE_* 覆盖，保证阈值走默认值，测试确定性 */
function childEnv() {
  const env = { ...process.env }
  delete env.GATE_ENGINE_DIV_SHARE
  return env
}

function runGate(fx) {
  const out = path.join(fx.dir, 'gate-report.json')
  let code = 0
  try {
    execFileSync(process.execPath, [GATE, '--in', fx.resultsPath, '--evidence', fx.evidPath, '--tax', fx.taxPath, '--out', out], { encoding: 'utf8', env: childEnv() })
  } catch (e) {
    code = e.status ?? 1
  }
  return { code, out, report: JSON.parse(fs.readFileSync(out, 'utf8')) }
}

function runFixer(fx, reportPath) {
  const ov = path.join(fx.dir, 'overrides.json')
  const cl = path.join(fx.dir, 'changelog.md')
  let code = 0
  let stdout = ''
  try {
    stdout = execFileSync(process.execPath, [FIXER, '--report', reportPath, '--evidence', fx.evidPath, '--tax', fx.taxPath, '--overrides', ov, '--changelog', cl], { encoding: 'utf8', env: childEnv() })
  } catch (e) {
    code = e.status ?? 1
    stdout = `${e.stdout || ''}${e.stderr || ''}`
  }
  return { code, stdout, overridesPath: ov, changelogPath: cl }
}

afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})

describe('门禁引擎分歧判定守卫（误归属二分定性）', () => {
  it('A: producerHits=0 占比 ≥80% → escalate_engine 定性 + 结构化诊断，且检查仍 FAIL（红灯不许变绿）', () => {
    // 20 条：8 agree + 8 引擎分歧（0 命中）+ 2 可见误归属 + 2 noMatch
    // → mismatch=10（50% ≥15% FAIL），producerHitsZero=8 → share=80% 恰在阈值边界（锁定 ≥ 语义）
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => agreeRow(i)),
      ...Array.from({ length: 8 }, (_, i) => blindRow(i)),
      ...Array.from({ length: 2 }, (_, i) => visibleRow(i)),
      ...Array.from({ length: 2 }, (_, i) => noMatchRow(i)),
    ]
    const { code, out, report } = runGate(buildFixture(rows))

    // 反虚假达标前提：定性改变，但失败本身不许消失
    expect(code).toBe(2)
    expect(report.passed).toBe(false)
    const check = report.checks.find(c => c.name === `准确性·误归属·${PRODUCT}`)
    expect(check.ok).toBe(false)

    const entry = (report.failures || []).find(f => f.check === `准确性·误归属·${PRODUCT}`)
    expect(entry).toBeTruthy()
    expect(entry.fixHint).toBe('escalate_engine')
    expect(entry.reason).toBe('engine_divergence')
    expect(entry.engineDivergence).toBeTruthy()
    expect(entry.engineDivergence.producerHitsZero).toBe(8)
    expect(entry.engineDivergence.share).toBeCloseTo(80, 0)
    expect(entry.engineDivergence.threshold).toBe(80)
    expect(entry.detail).toContain('0 命中')
    expect(entry.detail).toContain('引擎口径分歧')

    const acc = (report.accuracy || []).find(a => a.product === PRODUCT)
    expect(acc).toBeTruthy()
    expect(acc.reclassification).toMatchObject({ agree: 8, marginAgree: 0, mismatch: 10, noMatch: 2, producerHitsZero: 8 })
    expect(acc.reclassification.engineDivergenceShare).toBeCloseTo(80, 0)
    expect(report.thresholds.ENGINE_DIV_SHARE).toBe(80)
  })

  it('B: 可见误归属主导（0 命中占比 20% < 阈值）→ 维持 restrict_term 既有行为不回归', () => {
    // 10 条：8 可见误归属 + 2 引擎分歧 → share=20% → 不触发引擎分歧定性
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => visibleRow(i)),
      ...Array.from({ length: 2 }, (_, i) => blindRow(i)),
    ]
    const { code, report } = runGate(buildFixture(rows))

    expect(code).toBe(2)
    const entry = (report.failures || []).find(f => f.check === `准确性·误归属·${PRODUCT}`)
    expect(entry).toBeTruthy()
    expect(entry.fixHint).toBe('restrict_term')
    expect(entry.reason).toBeUndefined()
    expect(entry.engineDivergence).toBeUndefined()

    const acc = (report.accuracy || []).find(a => a.product === PRODUCT)
    expect(acc.reclassification.mismatch).toBe(10)
    expect(acc.reclassification.producerHitsZero).toBe(2)
    expect(acc.reclassification.engineDivergenceShare).toBeCloseTo(20, 0)
  })

  it('C: Fixer 收到 escalate_engine → 只升级人工（changelog 落"引擎口径分歧"）、零 override 写入', () => {
    // 复用用例 A 的形态生成 gate-report，喂给 Fixer
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => agreeRow(i)),
      ...Array.from({ length: 8 }, (_, i) => blindRow(i)),
      ...Array.from({ length: 2 }, (_, i) => visibleRow(i)),
      ...Array.from({ length: 2 }, (_, i) => noMatchRow(i)),
    ]
    const fx = buildFixture(rows)
    const gate = runGate(fx)
    expect(gate.report.failures.find(f => f.check === `准确性·误归属·${PRODUCT}`).fixHint).toBe('escalate_engine')

    const fixer = runFixer(fx, gate.out)
    // 退出码 1 = 无可修项（全部 needs_human）——修复器对引擎分歧永不自动动手
    expect(fixer.code).toBe(1)
    const changelog = fs.readFileSync(fixer.changelogPath, 'utf8')
    expect(changelog).toContain('引擎口径分歧')
    expect(changelog).not.toContain('✅')
    // 零 override：增量文件只能是空对象（无 families 键）
    const overrides = JSON.parse(fs.readFileSync(fixer.overridesPath, 'utf8'))
    expect(overrides).toEqual({})
  })
})
