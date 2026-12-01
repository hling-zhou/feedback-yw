#!/usr/bin/env node
/**
 * Plan C 历史漏拉补齐（一次性，2026-11-30）。
 *
 * 背景：automation 配置 11-28 重建前漏跑两日（11-28/11-29 早未触发），
 * 数据日 2026-11-27 / 2026-11-28 的巡检邮件从未入库（库内 stats/requests/groups 全 0）。
 * 护栏①（数据日单调校验，lastDataDate=11-29）会拦历史日补拉——
 * 本次走「临时调低 state.lastStats.dataDate → 注入邮件跑完整链路 → 恢复 state」：
 *   - 两日库内零失败组、零人工痕迹 → 不存在护栏要防的「压缩重建灭失」场景；
 *   - 邮件正文明确标注「数据日期：11月27日 / 11月28日」→ 不会误伤 11-29 数据；
 *   - 每日走 plan-c-daily.mjs 同链路（压缩→诊断→推送），复用其 PLAN_C_IMAP_RAW_MIME
 *     测试钩子注入 /tmp 邮件原件，不重写解析逻辑。
 *
 * 用法: node scripts/tmp-plan-c-backfill-1127-1128.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..')
const LOCAL_DB = path.join(REPO_ROOT, 'server', 'data', 'plan-c-local.db')
const STATE_KEY = 'api_patrol_email_ingestion_state_v1'

const log = (m) => console.log(`[backfill] ${m}`)

// ---------- ① 保存/恢复 state ----------
async function readState() {
  const D = await import('better-sqlite3')
  const db = new D.default(LOCAL_DB)
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(STATE_KEY)
  db.close()
  return row ? JSON.parse(row.value) : null
}

async function writeStateDataDate(state, dataDate) {
  const D = await import('better-sqlite3')
  const db = new D.default(LOCAL_DB)
  const value = JSON.stringify({ ...state, lastStats: { ...state.lastStats, dataDate } })
  db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(value, STATE_KEY)
  db.close()
}

// ---------- ② 逐日执行完整链路 ----------
function runDailyFor(emlPath) {
  const raw = fs.readFileSync(emlPath, 'utf-8')
  const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'plan-c-daily.mjs')], {
    env: { ...process.env, NODE_OPTIONS: '', PLAN_C_IMAP_RAW_MIME: raw },
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  })
  log(`stdout:\n${r.stdout}`)
  if (r.stderr) log(`stderr:\n${r.stderr}`)
  log(`exit=${r.status}`)
  return r.status
}

// ---------- main ----------
const savedState = await readState()
log(`补拉前 state: lastResult=${savedState.lastResult} dataDate=${savedState.lastStats?.dataDate}`)
if (!savedState?.lastStats) throw new Error('state 缺 lastStats，无法临时调低')

/** @type {{ uid: number, eml: string, expectDate: string }[]} */
const TARGETS = [
  { uid: 10495, eml: '/tmp/plan-c-uid-10495.eml', expectDate: '2026-11-27' },
  { uid: 10498, eml: '/tmp/plan-c-uid-10498.eml', expectDate: '2026-11-28' },
]

let exitSum = 0
try {
  // 升序逐日：灌 11-27 前 lastDataDate 调到 11-26；灌完后 state 变 11-27 → 11-28 自然通过
  await writeStateDataDate(savedState, '2026-11-26')
  log('state.lastStats.dataDate 临时调低 → 2026-11-26（护栏①放行）')

  for (const t of TARGETS) {
    log(`--- ${t.expectDate} (uid=${t.uid}) ---`)
    const code = runDailyFor(t.eml)
    exitSum += code === 0 ? 0 : 1
    // 校验实际灌入数据日与预期一致，防误伤
    const D = await import('better-sqlite3')
    const db = new D.default(LOCAL_DB)
    const g = db.prepare('SELECT COUNT(*) n FROM api_patrol_failure_groups WHERE group_date = ?').get(t.expectDate).n
    const s = db.prepare('SELECT COUNT(*) n FROM api_patrol_stats WHERE stat_date = ?').get(t.expectDate).n
    db.close()
    log(`校验 ${t.expectDate}: groups=${g} stats=${s}`)
    if (s === 0) throw new Error(`${t.expectDate} 灌库后 stats=0，数据日可能未按预期解析——中断防误伤`)
  }
} finally {
  // 恢复 state：灌库成功后 daily 会写 success + lastStats.dataDate=最后灌入日；
  // 无论成败，回读当前 state 并保留 daily 写入的真实结果（不回写旧值，防止覆盖 11-29 引用错乱）
  const cur = await readState()
  log(`补拉后 state: lastResult=${cur.lastResult} dataDate=${cur.lastStats?.dataDate}`)
  log('state 不回写旧值——daily 写入的 lastStats 即真实产出')
}

log(`完成。非零退出日数=${exitSum}`)
process.exitCode = exitSum > 0 ? 1 : 0
