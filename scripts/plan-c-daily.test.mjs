/**
 * Plan C 本机脚本全链测试（scripts/plan-c-daily.mjs，docs §10）。
 *
 * 真实链路：真临时持久库 + 真邮件 MIME（复用 Plan B 构造器）+ mock IMAP/MCP/推送目标。
 * 子进程跑脚本（真 main 入口），验证：
 * - 退出码语义（no_email→1；全链成功→0）
 * - 持久库压缩组数、诊断回填、收敛组
 * - 日包推送目标收到的包形态（三段完整、groups 含诊断）
 * - dry-run 不推送
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const exec = promisify(execFile)

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const EIP_CSV_HEADER = 'id,appId,requestId,requestMapping,userId,userName,bizCategory,bizTarget,bizNo,result,executionTimeMillis,createTime,diagnoseResult'
const ELB_CSV_HEADER = 'id,requestId,userId,resourceType,resourceOperation,startTime,endTime,resultStatus,errorMessage,dailyReport,realtimeReport,userName,executionTimeMillis,diagnoseResult'

/**
 * 样例数据日 = 昨天（本地日期）。禁用固定日期：脚本 §10.6 会清理 30 天窗口外的数据，
 * 固定日期 2026-11-09 在 12-09 之后落入窗口外——脚本收尾时把刚写入的压缩组清掉，
 * 全链用例的「持久库压缩组 = 1」断言随时间自然腐烂（12-16 修 CI 时定位）。
 * 用本地日期拼串，不用 toISOString（UTC 与本地差一天，每晚红 8 小时）。
 */
const pad2 = (n) => String(n).padStart(2, '0')
const dataDateObj = new Date(Date.now() - 24 * 3600 * 1000)
const DATA_DATE = `${dataDateObj.getFullYear()}-${pad2(dataDateObj.getMonth() + 1)}-${pad2(dataDateObj.getDate())}`
const DATA_DATE_CN = `${Number(DATA_DATE.slice(5, 7))}月${Number(DATA_DATE.slice(8, 10))}日`

/** 构造巡检邮件 MIME（复用 Plan B 测试同款形态）。 */
async function buildMime() {
  const eipCsv = [EIP_CSV_HEADER,
    `1,,req-pc-a,/acl/v3/floatingip/bind,u1,cmic_sim,绑定,IP,b1,0,100,${DATA_DATE} 10:00:00,`,
    `2,,req-pc-b,/acl/v3/floatingip/bind,u1,cmic_sim,绑定,IP,b2,0,200,${DATA_DATE} 10:30:00,`,
    `3,,req-pc-c,/acl/v3/floatingip/bind,u2,realuser,绑定,IP,b3,1,300,${DATA_DATE} 11:00:00,`,
  ].join('\n')
  const zip = new JSZip()
  zip.file(`华南-广州3_${DATA_DATE}.csv`, eipCsv)
  const zipB64 = await zip.generateAsync({ type: 'base64' })
  const html = `<html><body><p>数据日期：${DATA_DATE}</p><h3>📦 产品：弹性公网IP</h3>
    <table><tr><th>资源池</th><th>指标名称</th><th>接口名称</th><th>业务类型</th><th>成功率</th><th>正常比例</th><th>时长均值</th></tr>
    <tr><td>华南-广州3</td><td>绑定</td><td>/acl/v3/floatingip/bind</td><td>绑定</td><td>66.67%</td><td>-</td><td>-</td></tr></table></body></html>`
  const boundary = '----plan-c-test'
  return [
    'From: service@cmecloud.cn',
    'To: zhouhuiling@cmss.chinamobile.com',
    `Subject: 【API巡检报告】【${DATA_DATE_CN}】发现 1 款产品，共 1 条接口异常记录`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    '--' + boundary,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(html, 'utf-8').toString('base64'),
    '--' + boundary,
    `Content-Type: application/zip; name="EIP_VPC_${DATA_DATE}.zip"`,
    `Content-Disposition: attachment; filename="EIP_VPC_${DATA_DATE}.zip"`,
    'Content-Transfer-Encoding: base64',
    '',
    zipB64,
    '--' + boundary + '--',
  ].join('\r\n')
}

describe('Plan C 本机脚本全链', () => {
  let tmpDir = ''
  /** 12-06 测试隔离：每用例独立持久库——共享库下全链用例先跑会推进「已处理数据日」，
   * 11-26 护栏①（数据日 ≤ 已处理日拒绝重灌）使后序用例同数据日重灌被拒（组包前中断、
   * dump 不落），形成「单跑绿、全量红」互扰（先例：混合池拆批用例基线红）。 */
  let dbSeq = 0
  const freshDb = () => path.join(tmpDir, `plan-c-local-${String(++dbSeq).padStart(2, '0')}.db`)
  /** @type {http.Server | null} */
  let pushTarget = null
  let pushPort = 0
  /** @type {any[]} */
  let receivedPackages = []
  let mime = ''

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-plan-c-script-'))
    mime = await buildMime()

    // mock 推送目标（真实 HTTP 服务收包）
    pushTarget = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        try {
          receivedPackages.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ received: 5, stats: { inserted: 1 }, requests: { inserted: 3 }, groups: { written: 1 }, reportAction: 'sent' }))
        } catch {
          res.writeHead(400)
          res.end('{}')
        }
      })
    })
    await new Promise((r) => { /** @type {any} */ (pushTarget).listen(0, '127.0.0.1', r) })
    pushPort = /** @type {import('net').AddressInfo} */ (/** @type {any} */ (pushTarget).address()).port
  })

  afterAll(() => {
    /** @type {any} */ (pushTarget)?.close()
  })

  it('全链：拉取→压缩→诊断(mock MCP)→组包→推送（退出码 0）', async () => {
    // mock MCP 服务（JSON-RPC → final_conclusion 文本）
    const mcp = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        jsonrpc: '2.0', id: 1,
        result: { content: [{ type: 'text', text: '{"final_conclusion":"存在绑定关系，需先解绑"}' }] },
      }))
    })
    await new Promise((r) => { mcp.listen(0, '127.0.0.1', r) })
    const mcpPort = /** @type {import('net').AddressInfo} */ (/** @type {any} */ (mcp).address()).port

    const envFile = path.join(tmpDir, '.env-plan-c')
    const localDb = freshDb()
    fs.writeFileSync(envFile, [
      `PLAN_C_TARGET_URL=http://127.0.0.1:${pushPort}`,
      'PLAN_C_PUSH_API_KEY=test-push-key',
      'PLAN_C_IMAP_AUTH_CODE=test-imap-code',
      'PLAN_C_MCP_TOKEN=test-mcp-token',
      `PLAN_C_MCP_ENDPOINT=http://127.0.0.1:${mcpPort}/mcp-server/mcp`,
      `PLAN_C_LOCAL_DB=${localDb}`,
    ].join('\n'))

    // IMAP mock：拦截 imapflow import？脚本走 patrolEmailIngestion 的 imapflow 路径——
    // 真实 IMAP 不可用。注入方式：脚本子进程无法 setImapClientFactory——
    // 用环境变量 PLAN_C_IMAP_RAW_MIME 注入（脚本侧支持的测试钩子：有该变量时直接用其当邮件源，跳过 IMAP 连接）
    const { stdout, stderr } = await exec('node', [path.join(REPO, 'scripts', 'plan-c-daily.mjs')], {
      cwd: REPO,
      env: {
        ...process.env,
        PLAN_C_ENV_FILE: envFile,
        PLAN_C_IMAP_RAW_MIME: mime,
      },
      timeout: 120_000,
    })
    expect(stdout).toContain('[plan-c fetch] 结果=success')
    expect(stdout).toContain('[plan-c compress]')
    expect(stdout).toContain('[plan-c push] 推送成功')

    // 收包目标验证：三段完整 + groups 含诊断
    expect(receivedPackages.length).toBe(1)
    const pkg = receivedPackages[0].body
    expect(pkg.date).toBe(DATA_DATE)
    expect(pkg.stats).toHaveLength(1)
    expect(pkg.stats[0].rows).toHaveLength(1)
    expect(pkg.requests).toHaveLength(1)
    expect(pkg.requests[0].pool).toBe('华南-广州3')
    expect(pkg.groups.length).toBeGreaterThanOrEqual(1)
    const g = pkg.groups[0]
    expect(g.firstRequestId).toBe('req-pc-a')
    expect(g.rootCauseL1).toBe('业务冲突')       // mock 结论走真实分类链
    expect(g.diagnosisStatus).toBe('success')
    // 11-20 19:23 拍板：MCP 原始日志全文随包推（部署端「查看完整日志」数据源——曾断供致空）
    expect(typeof g.mcpRawResponse).toBe('string')
    expect(g.mcpRawResponse.length).toBeGreaterThan(0)

    // 持久库验证：压缩组 + 诊断回填
    const { execSync } = await import('node:child_process')
    void execSync
    process.env.AUTH_DATABASE_PATH = localDb
    process.env.SERVER_DATA_DIR = tmpDir
    const { getDb, closeDb } = await import('../server/db.js')
    getDb()
    const db = getDb()
    expect(db.prepare('SELECT COUNT(*) c FROM api_patrol_failure_groups WHERE group_date=?').get(DATA_DATE).c).toBe(1)
    expect(db.prepare("SELECT COUNT(*) c FROM api_patrol_diagnoses WHERE status='success'").get().c).toBe(1)
    closeDb()
    mcp.close()
  }, 180_000)

  it('no_email 退出码 1', async () => {
    const envFile = path.join(tmpDir, '.env-no-email')
    fs.writeFileSync(envFile, [
      `PLAN_C_TARGET_URL=http://127.0.0.1:${pushPort}`,
      'PLAN_C_PUSH_API_KEY=k',
      'PLAN_C_IMAP_AUTH_CODE=c',
      'PLAN_C_MCP_TOKEN=t',
      `PLAN_C_LOCAL_DB=${freshDb()}`,
    ].join('\n'))
    // 空 MIME 列表（imaps mock 返回 0 封）
    const { stdout } = await exec('node', [path.join(REPO, 'scripts', 'plan-c-daily.mjs')], {
      cwd: REPO,
      env: { ...process.env, PLAN_C_ENV_FILE: envFile, PLAN_C_IMAP_RAW_MIME: '__EMPTY__' },
      timeout: 60_000,
    }).catch((e) => e)  // 退出码 1 → execFile 抛错，捕获取 stdout
    expect(String(stdout)).toContain('no_email')
  }, 90_000)

  it('混合池拆批：同池 eip+slb 行按形态分两个 package 条目（PLAN_C_DUMP_PACKAGE 钩子）', async () => {
    // 构造混合池邮件：华南-广州3 同池 EIP_VPC（REST 形态 / 前缀）+ ELB（大写形态）两个附件——复现 11-09 真实形态。
    // 现状 bug：buildPackage 按池级 some() 判定，混合池整池打 elb 包 → eip 行形态错乱（部署端 api_path 空串）。
    const eipCsv = [EIP_CSV_HEADER,
      `11,,req-mix-eip,/acl/v3/floatingip/unbind/{ipId},u1,cmic_sim,解绑,IP,b1,0,100,${DATA_DATE} 10:00:00,`,
    ].join('\n')
    const elbCsv = [ELB_CSV_HEADER,
      `12,req-mix-elb,u2,LISTENER,UPDATE,${DATA_DATE} 10:05:00,,SUCCESS,,,realuser,50,`,
    ].join('\n')
    const zipEip = new JSZip()
    zipEip.file(`华南-广州3_${DATA_DATE}.csv`, eipCsv)
    const zipElb = new JSZip()
    zipElb.file('ELB_华南-广州3.csv', elbCsv)
    const [eipB64, elbB64] = await Promise.all([
      zipEip.generateAsync({ type: 'base64' }),
      zipElb.generateAsync({ type: 'base64' }),
    ])
    const html = `<html><body><p>数据日期：${DATA_DATE}</p>
      <h3>📦 产品：弹性公网IP</h3>
      <table><tr><th>资源池</th><th>指标名称</th><th>接口名称</th><th>业务类型</th><th>成功率</th><th>正常比例</th><th>时长均值</th></tr>
      <tr><td>华南-广州3</td><td>解绑</td><td>/acl/v3/floatingip/unbind/{ipId}</td><td>解绑</td><td>0%</td><td>-</td><td>-</td></tr></table>
      <h3>📦 产品：弹性负载均衡</h3>
      <table><tr><th>资源池</th><th>指标名称</th><th>接口名称</th><th>业务类型</th><th>成功率</th><th>正常比例</th><th>时长均值</th></tr>
      <tr><td>华南-广州3</td><td>更新监听器</td><td>LISTENER/UPDATE</td><td>UPDATE</td><td>100%</td><td>-</td><td>-</td></tr></table></body></html>`
    const boundary = '----plan-c-mixed'
    const mixedMime = [
      'From: service@cmecloud.cn',
      'To: zhouhuiling@cmss.chinamobile.com',
      `Subject: 【API巡检报告】【${DATA_DATE_CN}】发现 2 款产品，共 2 条接口异常记录`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      '--' + boundary,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(html, 'utf-8').toString('base64'),
      '--' + boundary,
      `Content-Type: application/zip; name="EIP_VPC_${DATA_DATE}.zip"`,
      `Content-Disposition: attachment; filename="EIP_VPC_${DATA_DATE}.zip"`,
      'Content-Transfer-Encoding: base64',
      '',
      eipB64,
      '--' + boundary,
      `Content-Type: application/zip; name="ELB_${DATA_DATE}.zip"`,
      `Content-Disposition: attachment; filename="ELB_${DATA_DATE}.zip"`,
      'Content-Transfer-Encoding: base64',
      '',
      elbB64,
      '--' + boundary + '--',
    ].join('\r\n')

    const envFile = path.join(tmpDir, '.env-mixed')
    fs.writeFileSync(envFile, [
      'PLAN_C_TARGET_URL=http://127.0.0.1:1',
      'PLAN_C_PUSH_API_KEY=k',
      'PLAN_C_IMAP_AUTH_CODE=c',
      'PLAN_C_MCP_TOKEN=t',
      'PLAN_C_MCP_ENDPOINT=http://127.0.0.1:1/mcp',   // 不可达 → 诊断 failed → 退出码 3（dump 在组包后已写）
      `PLAN_C_LOCAL_DB=${freshDb()}`,
    ].join('\n'))
    const dumpPath = path.join(tmpDir, 'pkg-mixed.json')
    const { stdout } = await exec('node', [path.join(REPO, 'scripts', 'plan-c-daily.mjs'), '--dry-run'], {
      cwd: REPO,
      env: {
        ...process.env,
        PLAN_C_ENV_FILE: envFile,
        PLAN_C_IMAP_RAW_MIME: mixedMime,
        PLAN_C_DUMP_PACKAGE: dumpPath,
      },
      timeout: 120_000,
    }).catch((e) => e)   // 退出码 3（MCP 全失败）→ execFile 抛错，捕获 stdout（dump 已写）
    expect(String(stdout)).toContain('[plan-c fetch] 结果=success')
    expect(fs.existsSync(dumpPath)).toBe(true)

    // 核心断言：华南-广州3 按行形态拆成 eip_vpc + elb 两个条目
    // （库被前序用例共享——日包=当日全量，行数断言用「目标行在内」而非「恰好 1 行」）
    const pkg = JSON.parse(fs.readFileSync(dumpPath, 'utf-8'))
    const gzEntries = pkg.requests.filter((r) => r.pool === '华南-广州3')
    expect(gzEntries).toHaveLength(2)
    const eipEntry = gzEntries.find((r) => r.package === 'eip_vpc')
    const elbEntry = gzEntries.find((r) => r.package === 'elb')
    expect(eipEntry).toBeTruthy()
    expect(elbEntry).toBeTruthy()
    // eip 行保持 REST 形态完整路径（防拆错）
    const eipRow = eipEntry.rows.find((r) => r.requestId === 'req-mix-eip')
    expect(eipRow).toBeTruthy()
    expect(eipRow.requestMapping).toBe('/acl/v3/floatingip/unbind/{ipId}')
    // elb 行保持大写形态
    const elbRow = elbEntry.rows.find((r) => r.requestId === 'req-mix-elb')
    expect(elbRow).toBeTruthy()
    expect(elbRow.resourceType).toBe('LISTENER')
  }, 150_000)

  it('超限切片：单条目超 5000 行切成多条目（12-06 华北-北京3 放量 5502 行 413 先例）', async () => {
    // 构造 5003 行 eip 邮件（超 5000 上限 3 行）——期望切片 2 条：5000 + 3，行集不相交、无损。
    const rows = [EIP_CSV_HEADER]
    for (let i = 1; i <= 5003; i++) {
      rows.push(`${i},,req-ovf-${i},/acl/v3/floatingip/bind,u1,cmic_sim,绑定,IP,b${i},0,100,${DATA_DATE} 10:00:00,`)
    }
    const eipCsv = rows.join('\n')
    const zip = new JSZip()
    zip.file(`华南-广州3_${DATA_DATE}.csv`, eipCsv)
    const zipB64 = await zip.generateAsync({ type: 'base64' })
    const html = `<html><body><p>数据日期：${DATA_DATE}</p><h3>📦 产品：弹性公网IP</h3>
      <table><tr><th>资源池</th><th>指标名称</th><th>接口名称</th><th>业务类型</th><th>成功率</th></tr>
      <tr><td>华南-广州3</td><td>绑定</td><td>/acl/v3/floatingip/bind</td><td>绑定</td><td>0%</td></tr></table></body></html>`
    const boundary = '----plan-c-overflow'
    const overflowMime = [
      'From: service@cmecloud.cn',
      'To: zhouhuiling@cmss.chinamobile.com',
      `Subject: 【API巡检报告】【${DATA_DATE_CN}】发现 1 款产品，共 5003 条接口异常记录`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      '--' + boundary,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(html, 'utf-8').toString('base64'),
      '--' + boundary,
      `Content-Type: application/zip; name="EIP_VPC_${DATA_DATE}.zip"`,
      `Content-Disposition: attachment; filename="EIP_VPC_${DATA_DATE}.zip"`,
      'Content-Transfer-Encoding: base64',
      '',
      zipB64,
      '--' + boundary + '--',
    ].join('\r\n')

    const envFile = path.join(tmpDir, '.env-overflow')
    fs.writeFileSync(envFile, [
      'PLAN_C_TARGET_URL=http://127.0.0.1:1',
      'PLAN_C_PUSH_API_KEY=k',
      'PLAN_C_IMAP_AUTH_CODE=c',
      'PLAN_C_MCP_TOKEN=t',
      'PLAN_C_MCP_ENDPOINT=http://127.0.0.1:1/mcp',   // 不可达 → 诊断 failed，dump 已写即断
      `PLAN_C_LOCAL_DB=${freshDb()}`,
    ].join('\n'))
    const dumpPath = path.join(tmpDir, 'pkg-overflow.json')
    // 680KB 样例超 Linux 单环境变量 128KB 上限（CI spawn E2BIG）→ 走文件钩子
    const overflowMimePath = path.join(tmpDir, 'overflow.mime')
    fs.writeFileSync(overflowMimePath, overflowMime)
    const { stdout } = await exec('node', [path.join(REPO, 'scripts', 'plan-c-daily.mjs'), '--dry-run'], {
      cwd: REPO,
      env: {
        ...process.env,
        PLAN_C_ENV_FILE: envFile,
        PLAN_C_IMAP_RAW_MIME_FILE: overflowMimePath,
        PLAN_C_DUMP_PACKAGE: dumpPath,
      },
      timeout: 120_000,
    }).catch((e) => e)   // 退出码 3（MCP 全失败）→ 捕获 stdout（dump 在组包后已写）
    expect(String(stdout)).toContain('[plan-c fetch] 结果=success')
    expect(String(stdout)).toContain('切片 2 条推送')
    expect(fs.existsSync(dumpPath)).toBe(true)

    // 切片形态断言：2 条目、行数 5000+3、无重复行、无丢失行
    const pkg = JSON.parse(fs.readFileSync(dumpPath, 'utf-8'))
    const ovfEntries = pkg.requests.filter((r) => r.pool === '华南-广州3' && r.package === 'eip_vpc')
    expect(ovfEntries).toHaveLength(2)
    expect(ovfEntries[0].rows).toHaveLength(5000)
    expect(ovfEntries[1].rows).toHaveLength(3)
    const ids = ovfEntries.flatMap((e) => e.rows.map((r) => r.requestId))
    expect(new Set(ids).size).toBe(5003)   // 无重复
    for (let i = 1; i <= 5003; i++) expect(ids).toContain(`req-ovf-${i}`)   // 无丢失
  }, 150_000)
})
