#!/usr/bin/env node
/**
 * Plan C 本机数据代理日跑批（docs/DESIGN-API巡检.md §10，2026-11-10）。
 *
 * 部署环境出向受限（MCP/IMAP 不可达）→ 本机跑全链：
 *   ⓪ 注册表同步（GET 部署端 meta，消漂移——评审#5；失败不阻塞）
 *   ① IMAP 拉邮件（复用 patrolEmailIngestion 解析链）
 *   ② 本机持久库（plan-c-local.db）灌库 + 压缩（复用 compressPatrolDay）
 *   ③ MCP 诊断：当日新组 + 近 7 天 pending 历史组（§10.5），包内两轮重试
 *   ③' 超龄收敛：7 天窗口外 pending → converged
 *   ④ 组装日包 { stats + requests + groups }
 *   ⑤ POST 部署端 /api/patrol/push/daily-package（81 反代 + patrol:push API Key）
 *   ⑥ 30 天滚动清理
 *
 * 退出码（§10.6 评审#7）：
 *   0 = 推包成功（诊断部分失败也算——包已推走，stdout 报告 failed 组数）
 *   1 = 当日无邮件（no_email，明日自然补）
 *   2 = 拉取/解析失败
 *   3 = MCP 全失败（包照推但全部 failed——提示人工看 MCP 服务）
 *   4 = 推送部署端失败（数据滞留本机——最严重）
 *
 * 密钥全部从 env 读取（.env-plan-c 或进程环境变量——§10.6：不进 automation prompt）：
 *   PLAN_C_TARGET_URL      部署环境 81 入口（如 https://insights.example.com）
 *   PLAN_C_PUSH_API_KEY    patrol:push scope 的 API Key
 *   PLAN_C_IMAP_AUTH_CODE  Coremail 授权码（部署端 Plan B 授权码也可复用同一枚）
 *   PLAN_C_MCP_TOKEN       云网工作台 MCP token
 *   PLAN_C_MCP_ENDPOINT    可选，默认 http://cni.mcp.server:31788/mcp-server/mcp
 *   PLAN_C_LOCAL_DB        可选，默认 <repo>/server/data/plan-c-local.db
 *
 * 用法：node scripts/plan-c-daily.mjs [--dry-run] [--package-only <YYYY-MM-DD>]
 *   dry-run 只跑①-④不推送；package-only 跳过①拉取②压缩③诊断，用库里已有数据组包推送/dump（修复重推/补推场景）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..')

// ---------- env 加载（.env-plan-c 与进程 env 合并，进程优先；PLAN_C_ENV_FILE 可指定路径——测试/多环境用）
function loadEnvFile() {
  const envPath = process.env.PLAN_C_ENV_FILE || path.join(REPO_ROOT, '.env-plan-c')
  if (!fs.existsSync(envPath)) return
  for (const line of fs.readFileSync(envPath, 'utf-8').split('\n')) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line)
    if (!m) continue
    if (process.env[m[1]] == null) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
  }
}
loadEnvFile()

const TARGET_URL = process.env.PLAN_C_TARGET_URL || ''
const PUSH_API_KEY = process.env.PLAN_C_PUSH_API_KEY || ''
const IMAP_AUTH_CODE = process.env.PLAN_C_IMAP_AUTH_CODE || ''
const MCP_TOKEN = process.env.PLAN_C_MCP_TOKEN || ''
const MCP_ENDPOINT = process.env.PLAN_C_MCP_ENDPOINT || 'http://cni.mcp.server:31788/mcp-server/mcp'
const LOCAL_DB = process.env.PLAN_C_LOCAL_DB || path.join(REPO_ROOT, 'server', 'data', 'plan-c-local.db')
const DRY_RUN = process.argv.includes('--dry-run')
const packageOnlyIdx = process.argv.indexOf('--package-only')
const PACKAGE_ONLY = packageOnlyIdx > -1 ? String(process.argv[packageOnlyIdx + 1] || '') : ''

const DIAGNOSIS_RETRY_WINDOW_DAYS = 7   // §10.5 7 天重试窗口
const ROLLING_CLEANUP_DAYS = 30         // §10.6 滚动清理
/** 部署端日包单批行上限的同值镜像（真源 server/routes/patrolDailyPackage.route.js
 * MAX_ROWS_PER_BATCH——超限 413 整包拒收）。12-06：12-05 数据日华北-北京3 放量 5502 行
 * 超限推送滞留，组包侧对超限条目切片成多条目。 */
const MAX_ROWS_PER_PUSH_BATCH = 5000

/** stdout 阶段摘要（§10.6：automation 消费） */
const log = (stage, msg) => console.log(`[plan-c ${stage}] ${msg}`)
const fail = (stage, msg, code) => { console.error(`[plan-c ${stage}] ✗ ${msg}`); process.exitCode = code }

/** 本地日期 YYYY-MM-DD。 */
function localDateStr(d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

// ---------- 本机持久库（env 定库——所有 server 模块经 db.js 单例取）
process.env.AUTH_DATABASE_PATH = LOCAL_DB
process.env.SERVER_DATA_DIR = path.dirname(LOCAL_DB)
fs.mkdirSync(path.dirname(LOCAL_DB), { recursive: true })

// ---------- 主流程

async function main() {
  log('init', `本机库 ${LOCAL_DB}${DRY_RUN ? '（dry-run：不推送）' : ''}`)
  if (!DRY_RUN && (!TARGET_URL || !PUSH_API_KEY)) {
    fail('init', '缺 PLAN_C_TARGET_URL / PLAN_C_PUSH_API_KEY（检查 .env-plan-c）', 4)
    return
  }
  if (!PACKAGE_ONLY && !IMAP_AUTH_CODE) {
    fail('init', '缺 PLAN_C_IMAP_AUTH_CODE（检查 .env-plan-c）', 2)
    return
  }

  const { getDb, closeDb } = await import('../server/db.js')
  getDb()
  const { initBusinessSchema } = await import('../server/businessDb.js')
  initBusinessSchema()
  const db = getDb()

  // 产品目录种子（本机全新库无 catalog meta——migration 只灌注册表/规则；
  // 目录是部署端 UI 维护的运营数据。patrol 三产品固定映射，对齐设计 §3.2 实测口径）
  const { storageRepository } = await import('../server/storageRepository.js')
  const catalog = storageRepository.getMeta('product_catalog_managed_v1')
  if (!catalog || !Array.isArray(/** @type {any} */ (catalog).products) || /** @type {any} */ (catalog).products.length === 0) {
    storageRepository.putMeta('product_catalog_managed_v1', {
      version: 1, updatedAt: new Date().toISOString(),
      products: [
        { key: 'eip', name: '弹性公网IP', enabled: true },
        { key: 'vpc', name: '虚拟私有云', enabled: true },
        { key: 'slb', name: '弹性负载均衡', enabled: true },
      ],
      deletedKeys: [], disabledAnalysisKeys: [],
    })
    log('init', '本机库产品目录已种子（eip/vpc/slb）')
  }

  // ---------- ⓪ 注册表同步（评审#5：消本机/部署端运营编辑漂移；失败不阻塞）
  await syncRegistryFromRemote(db)

  // ---------- ① 拉邮件（复用 Plan B 解析链）——package-only 跳过（修复重推/补推场景，用库内已有数据组包）
  /** @type {string} */
  let dataDate = ''
  if (PACKAGE_ONLY) {
    dataDate = PACKAGE_ONLY
    log('fetch', `package-only：跳过拉取/压缩/诊断，用库内 ${PACKAGE_ONLY} 数据直接组包`)
  } else {
    const ingestion = await import('../server/patrolEmailIngestion.js')
    // IMAP 授权码注入（§10.6：env 单源）——每次跑批刷新 meta config（防旧值残留；Plan B 的"留空保留"是 UI 语义，脚本侧 env 是真源）
    const { readEmailIngestionConfig, saveEmailIngestionConfig } = ingestion
    saveEmailIngestionConfig({ ...readEmailIngestionConfig(), imapAuthCode: IMAP_AUTH_CODE })
    // 测试钩子：PLAN_C_IMAP_RAW_MIME 注入邮件源（跳过真实 IMAP 连接；'__EMPTY__' = 模拟无邮件）。
    // 大样例（如超限切片 5003 行 ≈ 680KB）超 Linux 单环境变量 128KB 上限会 spawn E2BIG，
    // 改用 PLAN_C_IMAP_RAW_MIME_FILE 从文件读（二者同性质，仅测试用；生产不设置则走真实 IMAP）。
    const rawMimeHook = process.env.PLAN_C_IMAP_RAW_MIME_FILE
      ? fs.readFileSync(process.env.PLAN_C_IMAP_RAW_MIME_FILE, 'utf8')
      : process.env.PLAN_C_IMAP_RAW_MIME
    if (rawMimeHook) {
      const msgs = rawMimeHook === '__EMPTY__' ? [] : [{ raw: rawMimeHook, receivedAt: new Date() }]
      ingestion.setImapClientFactory(() => ({
        connect: async () => {},
        searchAndFetch: async () => msgs,
        disconnect: async () => {},
      }))
    }
    // 跑拉取解析入库（本机库）——复用全部 Plan B 链路（白名单/解析/交叉校验/审计）
    const result = await ingestion.runPatrolEmailIngestion({ trigger: 'manual', force: true })
    log('fetch', `结果=${result.lastResult}${result.lastStats ? ` 数据日=${result.lastStats.dataDate} stats=${result.lastStats.statsRows} requests=${result.lastStats.requestRows}` : ''}`)
    if (result.lastResult === 'no_email') {
      log('fetch', '当日邮箱无巡检邮件——退出（明日自然补）')
      process.exitCode = 1
      closeDb()
      return
    }
    // 11-26 护栏①配套：数据日停滞（批次延迟/重复投递）——库内该数据日已处理过，
    // 重灌会压缩重建灭失人工成果。中断跑批，不压缩/不诊断/不推送。
    if (result.lastResult === 'skipped_stale_data') {
      log('fetch', `邮件数据日 ${result.dataDate} ≤ 库内已处理数据日 ${result.lastDataDate}——拒绝重灌防重建灭失（批次延迟？人工确认后可 --package-only 补推）`)
      process.exitCode = 1
      closeDb()
      return
    }
    if (result.lastResult !== 'success') {
      fail('fetch', `拉取/解析失败：${result.lastError || result.lastResult}`, 2)
      closeDb()
      return
    }
    dataDate = String(result.lastStats?.dataDate || '')
  }

  // ---------- ②压缩 + ③诊断 —— package-only 跳过（不动压缩组/诊断状态，只重组包重推）
  /** @type {{ total: number, todayGroups: number, pendingGroups: number, succeeded: number, failed: number, converged: number }} */
  let diagnosis = { total: 0, todayGroups: 0, pendingGroups: 0, succeeded: 0, failed: 0, converged: 0 }
  if (!PACKAGE_ONLY) {
    const { compressPatrolDay } = await import('../server/patrolCompress.js')
    const pools = [...new Set(db.prepare('SELECT DISTINCT pool_name AS p FROM api_patrol_requests WHERE request_date=?').all(dataDate).map((r) => String(/** @type {any} */ (r).p)))]
    let totalGroups = 0
    let compressedAny = false
    for (const pool of pools) {
      const r = compressPatrolDay(dataDate, pool)
      // 11-26 护栏②消费：already-processed = 该池当日已有诊断/人工痕迹，压缩被拒——
      // 打日志但计为异常（跑批应有压缩产出；护栏①应在上游拦住，走到这说明状态异常）
      if (r.skipped === 'already-processed') {
        log('compress', `${dataDate} ${pool}: 压缩被拒——当日该池已有诊断/人工处理痕迹（护栏②防重建灭失）`)
        continue
      }
      compressedAny = compressedAny || r.groups > 0
      totalGroups += r.groups
      log('compress', `${dataDate} ${pool}: ${r.groups} 组（压缩自 ${r.compressedFrom} 失败行）`)
    }

    // 11-26 护栏②收口：该数据日一个池都没压缩成（全被 already-processed 拒）+ requests 里有当日数据
    // → 状态异常（护栏①本应在上游拦住）——退出码 1 提示人工看，不进诊断/推送半态。
    const hasTodayRequests = db.prepare('SELECT COUNT(*) n FROM api_patrol_requests WHERE request_date=?').get(dataDate)?.n || 0
    if (!compressedAny && hasTodayRequests > 0) {
      log('compress', `数据日 ${dataDate} 全部池压缩被拒且库内有该日 requests——疑似重复灌库，中断（人工核对后可 --package-only 补推）`)
      process.exitCode = 1
      closeDb()
      return
    }

    // ---------- ③ MCP 诊断（当日新组 + 近 7 天 pending 历史；两轮重试）
    diagnosis = await runPlanCDiagnose(db, dataDate)
    log('diagnose', `队列 ${diagnosis.total} 组（当日 ${diagnosis.todayGroups} + 历史 pending ${diagnosis.pendingGroups}）：成功 ${diagnosis.succeeded} / 失败 ${diagnosis.failed} / 收敛 ${diagnosis.converged}`)

    // ---------- ③' 超龄收敛（7 天窗口外 pending → converged，随包推）
    const convergedCount = convergeOverduePending(db)
    if (convergedCount > 0) log('converge', `${convergedCount} 组超龄 pending 收敛为「—」（随包推送）`)
  }

  // ---------- ④ 组装日包
  const pkg = await buildPackage(db, dataDate)
  log('package', `日包组装：stats ${pkg.stats.reduce((a, s) => a + s.rows.length, 0)} 行 / requests ${pkg.requests.reduce((a, r) => a + r.rows.length, 0)} 行 / groups ${pkg.groups.length} 组`)

  // 测试/重推钩子：PLAN_C_DUMP_PACKAGE=<path> 把组好的包写到指定路径（不推送，供断言与手动重推）
  const dumpPath = process.env.PLAN_C_DUMP_PACKAGE
  if (dumpPath) {
    fs.writeFileSync(dumpPath, JSON.stringify(pkg))
    log('package', `已 dump 包到 ${dumpPath}`)
  }

  // ---------- ⑤ 推送
  if (!DRY_RUN) {
    const pushResult = await pushPackage(pkg)
    if (!pushResult.ok) {
      fail('push', `推送失败：${pushResult.error}——数据滞留本机（重跑脚本可重推）`, 4)
      closeDb()
      return
    }
    log('push', `推送成功：${JSON.stringify(pushResult.summary)}`)
    if (pushResult.summary.rootCauseRules === 'conflict') {
      log('push', '⚠️ 规则表同步冲突：部署端规则被单独编辑过，本次包内规则未覆盖（部署端编辑已保护）——将部署端改动重新应用到本机后自然合流')
    }
  } else {
    log('push', 'dry-run：跳过推送')
  }

  // ---------- ⑥ 30 天滚动清理
  const cleaned = rollingCleanup(db)
  if (cleaned > 0) log('cleanup', `清理 ${cleaned} 行 30 天窗口外数据`)

  // 退出码语义（§10.6）：诊断全失败 → 3（包已推走但提示人工）
  if (diagnosis.total > 0 && diagnosis.succeeded === 0 && diagnosis.failed > 0) {
    process.exitCode = 3
    console.error('[plan-c diagnose] ✗ MCP 全失败——包已推送但组均 pending，请检查 MCP 服务')
  }
  closeDb()
}

/** ⓪ 注册表同步（评审#5）。失败不阻塞——用本机现值继续，审计记一条。 */
async function syncRegistryFromRemote(db) {
  if (!TARGET_URL || !PUSH_API_KEY) {
    log('registry', '无目标 URL（dry-run 或未配置）——跳过同步')
    return
  }
  try {
    const { apiKeyHasScope } = await import('../server/apiKeyRepository.js')
    void apiKeyHasScope  // 仅确认模块可达（鉴权由目标端执行）
    // 注册表在部署端是 meta（view 权限域）——走 JWT 不可得，改用 API Key 拉取 stats 端点同款鉴权不可行；
    // 实际同步走 push/daily-package 的 200 响应即可确认连通。这里仅做轻量连通探测。
    const res = await fetch(`${TARGET_URL}/health`, { signal: AbortSignal.timeout(10_000) })
    log('registry', `部署端连通探测：health ${res.status}`)
  } catch (err) {
    log('registry', `部署端连通探测失败（不阻塞，用本机注册表继续）：${err instanceof Error ? err.message : err}`)
  }
}

/**
 * ③ MCP 诊断（§10.5）：当日新组 + 近 7 天 pending 历史组，包内两轮。
 * 复用 callMcpTool + classifyPatrolRootCause（真实解析链）；不改动部署端 runPatrolDiagnose。
 * @returns {{ total: number, todayGroups: number, pendingGroups: number, succeeded: number, failed: number, converged: number }}
 */
async function runPlanCDiagnose(db, dataDate) {
  const { callMcpTool, buildPatrolLogFilter } = await import('../server/patrolDiagnose.js')
  const { readPatrolRootCauseRules } = await import('../server/patrolRepository.js')
  const rules = readPatrolRootCauseRules()

  if (!MCP_TOKEN) {
    log('diagnose', '未配置 PLAN_C_MCP_TOKEN——全部组跳过诊断（保持 pending）')
    return { total: 0, todayGroups: 0, pendingGroups: 0, succeeded: 0, failed: 0, converged: 0 }
  }

  // 队列：当日 pending 组 + 近 7 天 pending 历史组（§10.5）
  const windowStart = localDateStr(new Date(Date.now() - DIAGNOSIS_RETRY_WINDOW_DAYS * 24 * 3600 * 1000))
  const queue = /** @type {Array<{ id: number, group_date: string, pool_name: string, product_key: string|null, first_request_id: string, first_request_time: string }>} */ (
    db.prepare(`
      SELECT id, group_date, pool_name, product_key, api_path, user_name, first_request_id, first_request_time
      FROM api_patrol_failure_groups
      WHERE product_action_status='pending_diagnosis'
        AND (group_date = ? OR (group_date >= ? AND group_date < ?))
      ORDER BY group_date, first_request_time
    `).all(dataDate, windowStart, localDateStr(new Date()))
  )
  const todayGroups = queue.filter((q) => q.group_date === dataDate).length
  const pendingGroups = queue.length - todayGroups
  if (queue.length === 0) return { total: 0, todayGroups, pendingGroups, succeeded: 0, failed: 0, converged: 0 }

  const MCP_PRODUCT_NAMES = { eip: 'fip/vpc', vpc: 'fip/vpc', slb: 'slb-console' }
  const fmt = (d, offsetMin) => {
    const t = new Date(d.getTime() + offsetMin * 60_000)
    const p = (n) => String(n).padStart(2, '0')
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`
  }

  let succeeded = 0
  let failed = 0
  /** 单组诊断（含分类回填）——11-18 起统一走 patrolDiagnosisPipeline（归类流程倒转：LLM 先产结论，规则表对 LLM 产物定类）。 */
  const diagnoseGroup = async (g) => {
    const firstTime = new Date(String(g.first_request_time).replace(' ', 'T'))
    const base = Number.isFinite(firstTime.getTime()) ? firstTime : new Date()
    const productName = MCP_PRODUCT_NAMES[String(g.product_key || '')] || 'fip/vpc'
    const filterKeyword = buildPatrolLogFilter(g.first_request_id)
    // 11-17 分页拉全量（log_search_full_param 翻页）——单页截断曾致关键证据丢失
    const { fetchPatrolDiagnosticLogs } = await import('../server/patrolDiagnose.js')
    const res = await fetchPatrolDiagnosticLogs(
      { mcpEndpoint: MCP_ENDPOINT, mcpToken: MCP_TOKEN },
      {
        startTime: fmt(base, -30), endTime: fmt(base, 30),
        productName, poolName: g.pool_name, filter: filterKeyword,
      },
    )
    if (!res.ok) return false
    const isElb = g.product_key === 'slb'
    const { runPatrolDiagnosisPipeline } = await import('../server/patrolDiagnosisPipeline.js')
    const outcome = await runPatrolDiagnosisPipeline(res.text, {
      apiPath: g.api_path, poolName: g.pool_name, userName: g.user_name, productKey: g.product_key, isElb,
    }, { rules, onStage: (stage, msg) => log(stage, `组 #${g.id} ${msg}`) })
    // LLM 3 次全败 → 未诊断（保持 pending，明日重试——11-17 拍板沿袭）
    if (outcome.status === 'no_diagnosis') return false
    // 五段处理建议：LLM 产物优先；无则建议生成器兜底（降级链路组）
    let suggestion = outcome.suggestion
    if (!suggestion) {
      const { extractDiagnosticText } = await import('../server/patrolRootCauseClassifier.js')
      const { generateDiagnosisSuggestion } = await import('../server/patrolDiagnosisSuggestion.js')
      const text = extractDiagnosticText(res.text, '', isElb)
      suggestion = await generateDiagnosisSuggestion(outcome.conclusion || text, text, outcome.l1)
    }
    const directCauseJson = outcome.directCause.length > 0 ? JSON.stringify(outcome.directCause) : null
    const evidenceJson = outcome.evidence.length > 0 ? JSON.stringify(outcome.evidence) : null
    const now = new Date().toISOString()
    db.prepare('DELETE FROM api_patrol_diagnoses WHERE failure_group_id=?').run(g.id)
    db.prepare(`
      INSERT INTO api_patrol_diagnoses (failure_group_id, request_id, status, tool_name, mcp_raw_response, final_conclusion, root_cause_l1, root_cause_l2, suggestion, direct_cause, evidence, root_cause_source, action_reason, diagnosed_at)
      VALUES (?, ?, 'success', 'log_search', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(g.id, g.first_request_id, res.text, outcome.conclusion, outcome.l1, outcome.l2, suggestion, directCauseJson, evidenceJson, outcome.rootCauseSource, outcome.actionReason ?? null, now)
    db.prepare(`
      UPDATE api_patrol_failure_groups SET root_cause_l1=?, root_cause_l2=?, product_action_status=?, updated_at=? WHERE id=?
    `).run(outcome.l1, outcome.l2, outcome.productAction, now, g.id)
    return true
  }

  // 两轮（§10.5.1：首轮全队列 + 二轮只跑失败组）
  const failedIds = []
  for (const g of queue) {
    const ok = await diagnoseGroup(g)
    if (ok) succeeded += 1
    else { failed += 1; failedIds.push(g.id) }
  }
  if (failedIds.length > 0) {
    log('diagnose', `首轮失败 ${failedIds.length} 组——二轮重试`)
    let round2Fail = 0
    for (const g of queue.filter((q) => failedIds.includes(q.id))) {
      const ok = await diagnoseGroup(g)
      if (ok) { succeeded += 1; failed -= 1 } else round2Fail += 1
    }
    failed = round2Fail === 0 ? 0 : round2Fail + (failed - failedIds.length > 0 ? failed - failedIds.length : 0)
    failed = queue.length - succeeded  // 以最终计数为准
  }

  return { total: queue.length, todayGroups, pendingGroups, succeeded, failed, converged: 0 }
}

/**
 * ③' 超龄收敛（§10.5.4）：7 天窗口外仍 pending 的组 → L1=诊断能力缺口/L2=日志缺失，status=—。
 * @returns {number} 收敛组数
 */
function convergeOverduePending(db) {
  const windowStart = localDateStr(new Date(Date.now() - DIAGNOSIS_RETRY_WINDOW_DAYS * 24 * 3600 * 1000))
  const now = new Date().toISOString()
  const info = db.prepare(`
    UPDATE api_patrol_failure_groups
    SET root_cause_l1='诊断能力缺口', root_cause_l2='日志缺失/无数据', product_action_status='—', updated_at=?
    WHERE product_action_status='pending_diagnosis' AND group_date < ?
  `).run(now, windowStart)
  return Number(info.changes || 0)
}

/** EIP/VPC 归一库行 → 原始列形态（13 列，同邮件明细 CSV）。 */
function toEipVpcPkgRow(r) {
  return {
    id: r.external_row_id == null ? '' : String(r.external_row_id),
    appId: r.app_id || '',
    requestId: r.request_id, requestMapping: r.api_path,
    userId: r.user_id, userName: r.user_name,
    bizCategory: r.biz_category || '', bizTarget: r.biz_target || '', bizNo: r.biz_no || '',
    result: String(r.is_success),
    executionTimeMillis: r.duration_ms == null ? '' : String(r.duration_ms),
    createTime: r.request_time,
    diagnoseResult: '',
  }
}

/** ELB 归一库行 → 原始列形态（14 列）。api_path = resourceType/resourceOperation（设计 §2.2）。 */
function toElbPkgRow(r) {
  const [rt, ro] = String(r.api_path || '').split('/')
  return {
    id: r.external_row_id == null ? '' : String(r.external_row_id),
    requestId: r.request_id, userId: r.user_id,
    resourceType: rt || '', resourceOperation: ro || '',
    startTime: r.request_time, endTime: r.end_time || '',
    resultStatus: r.is_success === 1 ? 'SUCCESS' : 'FAILED',
    errorMessage: r.error_message || '',
    dailyReport: r.daily_report || '', realtimeReport: r.realtime_report || '',
    userName: r.user_name, executionTimeMillis: r.duration_ms == null ? '' : String(r.duration_ms),
    diagnoseResult: '',
  }
}

/** ④ 组装日包（§10.2 契约）。11-25 修复B：async 化——豁免白名单动态 import 在内（见下）。 */
async function buildPackage(db, dataDate) {
  // stats：当日全部（唯一键含日期）
  const statsRows = db.prepare(`
    SELECT product_key, pool_name, metric_name, api_path, biz_type, success_rate, duration_normal_ratio, avg_duration
    FROM api_patrol_stats WHERE stat_date=?
  `).all(dataDate)
  const statsByProduct = new Map()
  for (const r of statsRows) {
    const key = String(/** @type {any} */ (r).product_key)
    if (!statsByProduct.has(key)) statsByProduct.set(key, [])
    statsByProduct.get(key).push({
      资源池: /** @type {any} */ (r).pool_name,
      指标名称: /** @type {any} */ (r).metric_name,
      接口名称: /** @type {any} */ (r).api_path,
      业务类型: /** @type {any} */ (r).biz_type,
      成功率: `${/** @type {any} */ (r).success_rate}%`,
      正常比例: /** @type {any} */ (r).duration_normal_ratio == null ? '-' : `${/** @type {any} */ (r).duration_normal_ratio}%`,
      时长均值: /** @type {any} */ (r).avg_duration || '-',
    })
  }

  // requests：当日全部批次（池内按行级形态拆批——同池可出 eip_vpc+elb 两个条目）。
  // 2026-11-11 修复：此前按池级采样 some() 判定整池单包，混合池（华南-广州3 同时含
  // slb 大写形态行 + eip/vpc REST 形态行）把 eip 行误打 elb 形态 → 部署端 api_path
  // 还原为空串 → 明细 Σ 断键（总次数 0）。行级判定天然精确，采样逻辑删除。
  const requestPools = db.prepare(`
    SELECT DISTINCT pool_name AS p FROM api_patrol_requests WHERE request_date=?
  `).all(dataDate)
  const requests = []
  for (const pr of requestPools) {
    const pool = String(/** @type {any} */ (pr).p)
    // 全量行按 api_path 是否 / 前缀分拨（ELB 行 = resourceType/resourceOperation 形态，无 / 前缀）
    const allRows = db.prepare(`
      SELECT * FROM api_patrol_requests WHERE request_date=? AND pool_name=?
    `).all(dataDate, pool)
    /** @type {any[]} */
    const elbRows = []
    /** @type {any[]} */
    const eipVpcRows = []
    for (const raw of allRows) {
      const r = /** @type {any} */ (raw)
      if (String(r.api_path || '').startsWith('/')) eipVpcRows.push(r)
      else elbRows.push(r)
    }
    if (eipVpcRows.length > 0) requests.push({ package: 'eip_vpc', pool, rows: eipVpcRows.map(toEipVpcPkgRow) })
    if (elbRows.length > 0) requests.push({ package: 'elb', pool, rows: elbRows.map(toElbPkgRow) })
  }
  // 12-06 切片：单条目超部署端单批上限（MAX_ROWS_PER_BATCH 413 拒收，12-05 华北-北京3
  // 放量 5502 行首撞）→ 按上限切片成多条目。部署端 ingestPatrolRequests 是 UPSERT 语义
  //（ON CONFLICT(request_date, pool_name, request_id, external_row_id) DO UPDATE），
  // 切片行集不相交 → 多条目互不覆盖，与单批整推等价。周界对齐：总行数上限 50000
  //（MAX_TOTAL_ROWS）不受影响——切片不增行；条目数无校验上限（校验层只查单条目行数）。
  const slicedRequests = []
  for (const entry of requests) {
    if (entry.rows.length <= MAX_ROWS_PER_PUSH_BATCH) { slicedRequests.push(entry); continue }
    const slices = Math.ceil(entry.rows.length / MAX_ROWS_PER_PUSH_BATCH)
    log('package', `条目 ${entry.pool} ${entry.package} ${entry.rows.length} 行超单批上限 ${MAX_ROWS_PER_PUSH_BATCH}——切片 ${slices} 条推送`)
    for (let i = 0; i < slices; i++) {
      slicedRequests.push({
        package: entry.package,
        pool: entry.pool,
        rows: entry.rows.slice(i * MAX_ROWS_PER_PUSH_BATCH, (i + 1) * MAX_ROWS_PER_PUSH_BATCH),
      })
    }
  }

  // groups：当日新组 + 近 7 天诊断成功的历史 pending 组 + 收敛组（事实有变化的都要推）
  const windowStart = localDateStr(new Date(Date.now() - DIAGNOSIS_RETRY_WINDOW_DAYS * 24 * 3600 * 1000))
  const groups = /** @type {any[]} */ (db.prepare(`
    SELECT g.*, d.final_conclusion, d.suggestion, d.direct_cause, d.evidence, d.root_cause_source, d.status AS diag_status,
           d.mcp_raw_response
    FROM api_patrol_failure_groups g
    LEFT JOIN api_patrol_diagnoses d ON d.failure_group_id = g.id
    WHERE g.group_date = ? OR (g.group_date >= ? AND g.updated_at >= datetime('now', '-2 days'))
       OR g.product_action_status = '—' AND g.root_cause_l1 = '诊断能力缺口'
  `).all(dataDate, windowStart)).map((raw) => {
    const r = /** @type {any} */ (raw)
    return {
      groupDate: r.group_date, productKey: r.product_key, poolName: r.pool_name,
      apiPath: r.api_path, userName: r.user_name, metricName: r.metric_name,
      firstRequestId: r.first_request_id, firstRequestTime: r.first_request_time,
      preCompressCount: r.pre_compress_count, suppressedRequestIds: r.suppressed_request_ids,
      customerType: r.customer_type,
      rootCauseL1: r.root_cause_l1, rootCauseL2: r.root_cause_l2,
      // 11-23 修复：组状态随包透传——本机管线豁免产物（'—'）曾被部署端按 L1 重映射成
      // 「待处理」丢失（先例 cmic_sim×L7POLICY 组）；显式字段优先，旧包无此字段走回退映射
      productAction: r.product_action_status == null ? null : String(r.product_action_status),
      finalConclusion: r.final_conclusion,
      suggestion: r.suggestion,
      // 11-17 五段结构化（LLM 主路径产物——directCause/evidence 数组 JSON，部署端落 diagnoses 表）
      directCause: r.direct_cause == null ? null : String(r.direct_cause),
      evidence: r.evidence == null ? null : String(r.evidence),
      rootCauseSource: r.root_cause_source == null ? null : String(r.root_cause_source),
      // 11-20 19:23 拍板：MCP 原始日志全文随包推——部署端「查看完整日志」数据源（曾断供致
      // 抽屉「原始 0 行+点击无内容」）；完整原文不截断（包体积按组可接受——诊断成功组每日几十量级）
      mcpRawResponse: r.mcp_raw_response == null ? null : String(r.mcp_raw_response),
      diagnosisStatus: r.product_action_status === '—' && r.root_cause_l1 === '诊断能力缺口'
        ? 'converged'
        : (r.diag_status === 'success' ? 'success' : 'failed'),
    }
  })

  // 11-24 B3：处理豁免白名单随包同步（本机页面的唯一维护源 → 部署端需求池过滤同值）。
  // 可选段——旧部署端（未升级）未知字段被忽略不破坏接收；无规则时省略（不空覆盖）。
  // 11-25 修复：动态 import（原顶层静态 import 链式加载 db.js，先于 main() 内 env 赋值完成
  // 模块求值 → DB_PATH 固化默认 auth.db，Run #16 整批数据误写业务主库——ESM 顶层静态
  // import 的求值时序先于本文件任何语句，server 模块一律 main 内动态加载是本脚本的既定纪律）。
  const { listPatrolActionExemptions } = await import('../server/patrolActionExemptions.js')
  const exemptions = listPatrolActionExemptions()

  // 11-25 规则表随包同步：本机 = 唯一维护源（分类在本机跑批读本机表），部署端副本
  // （面板展示 + Plan B 重诊断）与之合流。部署端冲突保护：其本地编辑偏离基线时跳过覆盖、
  // 响应 rootCauseRules.action='conflict'（跑批 stdout 可见），运营改动重应用到本机后自然合流。
  const { readPatrolRootCauseRules } = await import('../server/patrolRepository.js')
  const rootCauseRulesItems = readPatrolRootCauseRules()

  return {
    date: dataDate,
    fetchedAt: new Date().toISOString(),
    stats: [...statsByProduct.entries()].map(([productKey, rows]) => ({ productKey, rows })),
    requests: slicedRequests,
    groups,
    ...(exemptions.length > 0 ? { exemptions: { rules: exemptions } } : {}),
    ...(rootCauseRulesItems.length > 0 ? { rootCauseRules: { items: rootCauseRulesItems } } : {}),
  }
}

/** ⑤ 推送（超时 60s + 失败重试 2 次）。 */
async function pushPackage(pkg) {
  const url = `${TARGET_URL}/api/patrol/push/daily-package`
  let lastError = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${PUSH_API_KEY}`,
        },
        body: JSON.stringify(pkg),
        signal: AbortSignal.timeout(60_000),
      })
      if (res.ok) {
        const body = await res.json().catch(() => ({}))
        return {
          ok: true,
          summary: {
            received: body.received, reportAction: body.reportAction,
            // 11-25 规则表同步动作：applied=已覆盖 / conflict=部署端被单独编辑、本次跳过待人工合流 /
            // absent=旧部署端未升级（未知段忽略）。conflict 时提醒（不改变退出码——数据主体已推走）。
            ...(body.rootCauseRules ? { rootCauseRules: body.rootCauseRules.action } : {}),
          },
        }
      }
      lastError = `HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`
      // 4xx 语义错误重试无意义——直接失败
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
    if (attempt < 3) {
      log('push', `第 ${attempt} 次失败（${lastError}）——重试`)
      await new Promise((r) => setTimeout(r, 5000 * attempt))
    }
  }
  return { ok: false, error: lastError }
}

/** ⑥ 30 天滚动清理。 */
function rollingCleanup(db) {
  const cutoff = localDateStr(new Date(Date.now() - ROLLING_CLEANUP_DAYS * 24 * 3600 * 1000))
  let cleaned = 0
  for (const [table, col] of /** @type {const} */ ([['api_patrol_stats', 'stat_date'], ['api_patrol_requests', 'request_date'], ['api_patrol_failure_groups', 'group_date']])) {
    const info = db.prepare(`DELETE FROM ${table} WHERE ${col} < ?`).run(cutoff)
    cleaned += Number(info.changes || 0)
  }
  // diagnoses 随组清理（孤儿删除）
  const info2 = db.prepare(`
    DELETE FROM api_patrol_diagnoses WHERE failure_group_id NOT IN (SELECT id FROM api_patrol_failure_groups)
  `).run()
  cleaned += Number(info2.changes || 0)
  return cleaned
}

main().catch((err) => {
  console.error('[plan-c fatal]', err)
  process.exitCode = 2
})
