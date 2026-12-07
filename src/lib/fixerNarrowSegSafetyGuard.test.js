/* Fixer 泛词收窄段级安全守卫 —— 防回潮：seg.replace/家族筛选/crossFam 的 substring 粗暴性。
 *
 * 缺陷（2026-12-07 披露，同日修复）：fix-classification.cjs 的 restrict_term /
 * restrict_overbroad 分支用 fam.re.includes(term) 选家族 + seg.replace(term, narrow)
 * 改正则，把正则当纯文本做手术——看不见 | 是"或"、(...) 是分组，导致三种破坏形态：
 *   形态1 掏心：复合段（如「带宽不符」）"含有"泛词即被全文替换 → 段内结构被破坏、
 *     原有匹配失配（「带宽不符」→「(带宽(不足|不符|超限)|限速)不符」，真实工单不会
 *     出现「带宽不足不符」，段等于死掉）。
 *   形态2 修错对象：家族筛选也用 substring → 全复合段的家族抢先中招被改坏并 break，
 *     真正含裸段的家族从未被检查——误吸源毫发无损，无辜家族被写死，两头全错。
 *   形态3 撕开分组：split('|') 沿所有竖线切包括 (...) 内部，伪段替换后 join 重组，
 *     正则碰巧合法但语义扩散出从未 intended 的组合（配额(提升|申请) → (配额|份额)(提升|申请)，
 *     凭空多出「份额提升」「份额申请」）。当前词库零分组段实例，属防御性场景。
 *
 * 修复拍板（2026-12-07，段级精确匹配）：
 *   - 收窄只在「段 === 裸泛词」上动刀（seg === term 精确替换），复合段/被撕开的
 *     伪段永不触碰；
 *   - 家族筛选从 substring 改为 segs.includes(term) 精确匹配——复合段家族跳过
 *     （continue 找下一个），只有含裸段的家族才被修；
 *   - crossFam 歧义信号同步收紧：只有裸段才算「泛词存在于正则中」的信号；
 *   - 全家族无裸段时升级人工（needsHuman），reason 区分「仅复合段形式存在」与
 *     「无明确泛词可收窄」两种形态。
 *
 * 本守卫锁定五条行为契约（红绿自证，先红后绿）：
 *   A 混合形态：同一家族内裸段收窄生效 + 复合段原样保留（形态1 防回潮）。
 *   B 纯复合形态：crossFam 判 false → 「无明确泛词可收窄」升级人工 + 零 override
 *     （形态2 信号源防回潮；旧代码会掏心复合段并落盘）。
 *   C 替罪羊排序陷阱：复合段家族在前 + 裸段家族在后 → 修裸段家族、复合段家族
 *     零触碰（形态2 防回潮；旧代码掏心前者并 break，漏修后者）。
 *   D 分组段 + subs 裸段：fam.re 仅含被撕开的伪段（无裸段）但 subs 有裸段 →
 *     crossFam 真、家族循环无裸段可修 → 「仅以复合段形式存在」升级人工 + 零
 *     override（形态3 防回潮；伪段永 != 裸词，分组段原样保留）。
 *   E restrict_overbroad 孪生分支同款行为（待确认率路径与 restrict_term 同构）。
 *
 * 实现方式：spawn 真实 scripts/fix-classification.cjs 子进程，fixture 全部写进
 * os.tmpdir() 临时目录，不读写仓库 dist/ 与 scripts/taxonomy-overrides.json。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const FIXER = path.join(ROOT, 'scripts', 'fix-classification.cjs')
const PRODUCT = '测试产品Y'

const tmpDirs = []
function buildFixture(taxFamilies, evidenceRows, fixHint = 'restrict_term') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixer-narrow-seg-guard-'))
  tmpDirs.push(dir)
  const report = {
    passed: false,
    failures: [{
      check: `准确性·误归属·${PRODUCT}`, product: PRODUCT, derived: false,
      fixHint,
      detail: 'N 张工单 Producer 指派家族 ≠ 门禁 top-1',
      evidence: evidenceRows.map(e => ({ id: e.id, text: e.text, fam: e.fam })),
    }],
  }
  const tax = [{ p: PRODUCT, families: taxFamilies }]
  const evid = [{ p: PRODUCT, rows: evidenceRows }]
  const reportPath = path.join(dir, 'gate-report.json')
  const evidPath = path.join(dir, 'evidence-rows.json')
  const taxPath = path.join(dir, 'taxonomy-current.json')
  fs.writeFileSync(reportPath, JSON.stringify(report))
  fs.writeFileSync(evidPath, JSON.stringify(evid))
  fs.writeFileSync(taxPath, JSON.stringify(tax))
  return { dir, reportPath, evidPath, taxPath }
}

/** 子进程环境剔除 GATE_* 覆盖，保证 Fixer 走默认路径，测试确定性 */
function childEnv() {
  const env = { ...process.env }
  delete env.GATE_ENGINE_DIV_SHARE
  return env
}

function runFixer(fx) {
  const ov = path.join(fx.dir, 'overrides.json')
  const cl = path.join(fx.dir, 'changelog.md')
  let code = 0
  let stdout = ''
  try {
    stdout = execFileSync(process.execPath, [FIXER, '--report', fx.reportPath, '--evidence', fx.evidPath, '--tax', fx.taxPath, '--overrides', ov, '--changelog', cl], { encoding: 'utf8', env: childEnv() })
  } catch (e) {
    code = e.status ?? 1
    stdout = `${e.stdout || ''}${e.stderr || ''}`
  }
  return { code, stdout, overridesPath: ov, changelogPath: cl }
}

function readOverrides(r) {
  return JSON.parse(fs.readFileSync(r.overridesPath, 'utf8'))
}

function readChangelog(r) {
  return fs.readFileSync(r.changelogPath, 'utf8')
}

afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})

describe('Fixer 泛词收窄段级安全守卫', () => {
  it('A: 混合形态——同一家族裸段「带宽」收窄生效，复合段「带宽不符」原样保留（形态1 防回潮）', () => {
    // 家族乙 re 含裸段「带宽」+ 复合段「带宽不符」。旧代码 substring replace 会把
    // 「带宽不符」掏心成「(带宽(不足|不符|超限)|限速)不符」；修后复合段必须原样。
    const famB = { key: 'beta', name: '家族乙', re: '带宽|带宽不符' }
    const fx = buildFixture(
      [famB],
      [{ id: 'T-1', text: '带宽拉满导致丢包，带宽不符预期', status: 'classified', fam: 'beta', sub: null }]
    )
    const { code, ...r } = runFixer(fx)
    expect(code).toBe(0)
    const ov = readOverrides(r)
    const famOv = ov[PRODUCT].families.find(f => f.name === '家族乙')
    expect(famOv.re).toBe('(带宽(不足|不符|超限)|限速)|带宽不符')

    // 复合段未被掏心的行为级反证：新 re 的匹配能力保持——原复合词仍匹配、
    // 收窄后的具体形态可匹配、原裸泛词宽匹配消失（收窄语义生效）。
    const newRe = new RegExp(`(?:${famOv.re})`)
    expect(newRe.test('带宽不符预期')).toBe(true)
    expect(newRe.test('带宽不足需扩容')).toBe(true)
    expect(newRe.test('带宽拉满导致丢包')).toBe(false)
  })

  it('B: 纯复合形态——crossFam 判 false → 「无明确泛词可收窄」升级人工 + 零 override（形态2 信号源防回潮）', () => {
    // 唯一家族 re 全是复合段（无裸段、无 subs）。旧代码 crossFam 用 substring 命中 →
    // 掏心改坏并落盘；修后 crossFam 只认裸段 → 判 false → 走「无明确泛词」升级。
    const famB = { key: 'beta', name: '家族乙', re: '带宽不符|带宽未达|带宽异常' }
    const fx = buildFixture(
      [famB],
      [{ id: 'T-1', text: '带宽不符预期，业务受影响', status: 'classified', fam: 'beta', sub: null }]
    )
    const { code, ...r } = runFixer(fx)
    expect(code).toBe(1)
    expect(readOverrides(r)).toEqual({})
    const changelog = readChangelog(r)
    expect(changelog).toContain('无明确泛词可收窄')
    expect(changelog).not.toContain('✅')
  })

  it('C: 替罪羊排序陷阱——复合段家族在前被跳过，修到含裸段家族（形态2 防回潮）', () => {
    // 家族乙（复合段-only）排在前、家族甲（裸段）排在后。旧代码 substring 先命中
    // 家族乙 → 掏心 + break，家族甲从未被检查（两头全错）；修后家族乙零触碰、
    // 家族甲裸段正确收窄。
    const famB = { key: 'beta', name: '家族乙', re: '带宽不符|带宽未达' }
    const famA = { key: 'alpha', name: '家族甲', re: '带宽' }
    const fx = buildFixture(
      [famB, famA],
      [{ id: 'T-1', text: '带宽问题请尽快处理，业务受影响', status: 'classified', fam: 'beta', sub: null }]
    )
    const { code, ...r } = runFixer(fx)
    expect(code).toBe(0)
    const ov = readOverrides(r)
    // 修到的是含裸段的家族甲
    const famAOv = ov[PRODUCT].families.find(f => f.name === '家族甲')
    expect(famAOv.re).toBe('(带宽(不足|不符|超限)|限速)')
    // 替罪羊家族乙零触碰：不进 overrides
    expect(ov[PRODUCT].families.find(f => f.name === '家族乙')).toBeUndefined()
  })

  it('D: 分组段撕开形态——伪段永≠裸词不被触碰，「仅以复合段形式存在」升级人工（形态3 防回潮）', () => {
    // 家族乙 re 为分组段「配额(提升|申请)」，家族甲 subs 含裸段「配额」→ crossFam 经
    // subs 判真；家族循环里「配额(提升」「申请)」两伪段均 != 裸词「配额」→ 无家族可修
    // → 升级人工（reason 区分复合段形态）。旧代码掏心伪段并落盘语义扩散的坏正则。
    const famA = { key: 'alpha', name: '家族甲', re: '其他词', subs: [{ key: 'sb', name: '子题', re: '配额' }] }
    const famB = { key: 'beta', name: '家族乙', re: '配额(提升|申请)' }
    const fx = buildFixture(
      [famB, famA],
      [{ id: 'T-1', text: '配额提升流程繁琐，配额申请入口找不到', status: 'classified', fam: 'beta', sub: null }]
    )
    const { code, ...r } = runFixer(fx)
    expect(code).toBe(1)
    expect(readOverrides(r)).toEqual({})
    const changelog = readChangelog(r)
    expect(changelog).toContain('仅以复合段形式存在')
    expect(changelog).not.toContain('✅')
  })

  it('E: restrict_overbroad 孪生分支——替罪羊跳过 + 裸段收窄同款行为（待确认率路径）', () => {
    // restrict_overbroad 与 restrict_term 是结构相同的孪生分支（同款筛选/替换代码），
    // 修复必须两边同步——本用例锁定待确认率路径的段级安全行为。
    const famB = { key: 'beta', name: '家族乙', re: '带宽不符|带宽未达' }
    const famA = { key: 'alpha', name: '家族甲', re: '带宽' }
    const fx = buildFixture(
      [famB, famA],
      [{ id: 'P-1', text: '带宽类问题待确认处理方案', status: 'pending', fam: 'beta', sub: null }],
      'restrict_overbroad'
    )
    const { code, ...r } = runFixer(fx)
    expect(code).toBe(0)
    const ov = readOverrides(r)
    const famAOv = ov[PRODUCT].families.find(f => f.name === '家族甲')
    expect(famAOv.re).toBe('(带宽(不足|不符|超限)|限速)')
    expect(ov[PRODUCT].families.find(f => f.name === '家族乙')).toBeUndefined()
  })
})
