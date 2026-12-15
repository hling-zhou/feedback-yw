import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { FASTIFY_SCHEMA_OPTIONS } from '../schemas/common.js'

/**
 * API 巡检溯源页查询 API（M6.1）· docs/DESIGN-API巡检.md §7.1。
 * 验收：异常接口列表（stats 驱动+明细 Σ 重算+跨日口径+<99.5 优先排序）；
 * 失败请求列表（groups 直读+复合搜索 9 字段+未诊断状态筛选）；
 * 详情（诊断原文+处理闭环 PATCH：提交=已处理/暂存=处理中+审计 before/after）。
 */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-patrol-query-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-patrol-query-xx'

let sqliteAvailable = false
try {
  const { closeDb, getDb } = await import('../db.js')
  closeDb()
  getDb()
  closeDb()
  sqliteAvailable = true
} catch {
  sqliteAvailable = false
}

const describeQuery = sqliteAvailable ? describe : describe.skip

/** @type {import('fastify').FastifyInstance} */
let app
/** @type {import('better-sqlite3').Database} */
let db
let token = ''

describeQuery('patrol query API', () => {
  beforeAll(async () => {
    const { closeDb, getDb } = await import('../db.js')
    closeDb()
    getDb()
    db = getDb()
    const { initBusinessSchema } = await import('../businessDb.js')
    initBusinessSchema()

    const { createUser } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const admin = await createUser({
      username: 'patrol_query_admin', password: 'AdminPass12345!', team: '综合管理组', role: 'admin',
    })
    token = signAccessToken(admin)

    const { registerAuthHooks } = await import('../middleware.js')
    const { registerPatrolQueryRoutes } = await import('./patrolQuery.js')
    app = Fastify({ logger: false, ...FASTIFY_SCHEMA_OPTIONS })
    registerAuthHooks(app)
    registerPatrolQueryRoutes(app)
    await app.ready()

    seedData()
  })

  afterAll(async () => {
    await app?.close()
    const { closeDb } = await import('../db.js')
    closeDb()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const authHeader = () => ({ authorization: `Bearer ${token}` })
  const authHeaderJson = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' })


  // ── ①异常接口列表 ──
  it('单日：成功率/次数从明细重算（对拍手工值）+ <99.5% 优先在前', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/interfaces?date=2026-08-10',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    // 广州3 订购：1 失败 8 成功 → 重算 88.89%（与 stats 推送值一致）
    const order = rows.find((r) => r.pool === '华南-广州3' && r.metricName === '订购')
    expect(order).toBeTruthy()
    expect(order.totalCount).toBe(9)
    expect(order.failCount).toBe(1)
    expect(Number(order.successRate)).toBeCloseTo(88.89, 1)
    // 排序：<99.5% 在前（广州3 订购 88.89% 应在 96.72% 前）
    const idxA = rows.findIndex((r) => r.pool === '华南-广州3' && r.metricName === '订购')
    const idxB = rows.findIndex((r) => r.metricName === '绑定' && r.successRate === 96.72)
    expect(idxA).toBeLessThan(idxB)
  })

  it('跨日（range=custom 7d）：成功率/次数=Σ 加权重算；时长均值/正常比例=null（跨日显示—）', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/interfaces?startDate=2026-08-10&endDate=2026-08-11',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    const order = rows.find((r) => r.pool === '华南-广州3' && r.metricName === '订购')
    // 两日合计：8月10 9行（8成1败）+ 8月11 2行（fail-2+fail-3 全败）= 11 请求 3 失败 → 72.73%
    expect(order.totalCount).toBe(11)
    expect(order.failCount).toBe(3)
    expect(Number(order.successRate)).toBeCloseTo(72.73, 1)
    // 跨日 avg_duration=null（C 拍板：跨日显示"—"）
    expect(order.avgDuration).toBe(null)
    expect(order.durationNormalRatio).toBe(null)
  })

  it('stats 有行但当日无明细 → 次数 0 不 crash（边界 §3.5）', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/interfaces?date=2026-08-12',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    const lonely = rows.find((r) => r.metricName === '续订')
    expect(lonely).toBeTruthy()
    expect(lonely.totalCount).toBe(0)
    expect(lonely.failCount).toBe(0)
  })

  // ── ②失败请求列表（复合搜索）──
  it('groups 直读：L1·L2 回传 + 复合搜索（根因 L1 过滤/未诊断状态筛选）', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    expect(rows.length).toBe(4) // 4 组：诊断缺口2 + 待处理1 + 未诊断1 + slb对照1（11-17 产品筛选用）
    // L1/L2 Tag 数据直读（不 join；11-18 manual 列也回传——前端 displayRootCause 做优先派生）
    const pending = rows.find((r) => r.rootCauseL1 === '业务冲突')
    expect(pending.rootCauseL2).toBe('绑定关系未解除')
    expect(pending.productActionStatus).toBe('待处理')
    expect(pending.rootCauseL1Manual).toBe('参数无效&校验失败')
    expect(pending.rootCauseL2Manual).toBe('传参缺失')

    // 根因 L1 筛选——11-19 升级 COALESCE 有效根因口径：fail-2 已被 manual 修正为
    // 「参数无效&校验失败」，按业务冲突筛选不再命中（旧口径下命中=红绿证明点）
    const r1 = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&rootCauseL1=业务冲突',
      headers: authHeader(),
    })
    expect(r1.json().rows).toHaveLength(0)
    // 有效根因筛选：修正值可筛到（manual 优先）
    const r1b = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&rootCauseL1=' + encodeURIComponent('参数无效&校验失败'),
      headers: authHeader(),
    })
    expect(r1b.json().rows).toHaveLength(1)
    expect(r1b.json().rows[0].firstRequestId).toBe('fail-2')
    // L2 有效口径：manual L2（传参缺失）可筛，原 L2（绑定关系未解除）不再命中 fail-2
    const r1c = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&rootCauseL2=' + encodeURIComponent('绑定关系未解除'),
      headers: authHeader(),
    })
    expect(r1c.json().rows).toHaveLength(0)
    // 下钻参数：poolName 等值 + apiPathExact 精确（与 rootCauseL1 组合）
    const r1d = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&rootCauseL1=' + encodeURIComponent('诊断能力缺口') + '&poolName=' + encodeURIComponent('华南-广州3'),
      headers: authHeader(),
    })
    expect(r1d.json().rows).toHaveLength(1) // 缺口组在华南-广州3（fail-1）
    const r1e = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&rootCauseL1=' + encodeURIComponent('诊断能力缺口') + '&poolName=' + encodeURIComponent('华北-北京3'),
      headers: authHeader(),
    })
    expect(r1e.json().rows).toHaveLength(0)
    const r1f = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&apiPathExact=' + encodeURIComponent('/customer/v3/order/create/floatingip') + '&poolName=' + encodeURIComponent('华南-广州3'),
      headers: authHeader(),
    })
    expect(r1f.json().rows).toHaveLength(3) // fail-1(缺口)+fail-2(修正)+fail-3(未诊断) 同接口同池

    // 未诊断状态筛选（PENDING 组——11-17 加 slb 对照组后为 2：fail-3 + fail-s1）
    const r2 = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&status=未诊断',
      headers: authHeader(),
    })
    expect(r2.json().rows).toHaveLength(2)
  })

  it('需产品侧处理快捷筛选包含待处理、处理中、已处理，排除其他状态', async () => {
    const query = () => app.inject({
      method: 'GET',
      url: `/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&status=${encodeURIComponent('需产品侧处理')}`,
      headers: authHeader(),
    })
    const updateStatus = db.prepare('UPDATE api_patrol_failure_groups SET product_action_status=? WHERE first_request_id=?')
    try {
      const pendingOnly = await query()
      expect(pendingOnly.statusCode).toBe(200)
      expect(pendingOnly.json().rows.map((row) => row.productActionStatus)).toEqual(['待处理'])

      updateStatus.run('处理中', 'fail-1')
      const inProgress = await query()
      expect(inProgress.json().rows.map((row) => row.productActionStatus).sort()).toEqual(['处理中', '待处理'].sort())

      updateStatus.run('已处理', 'fail-3')
      const processed = await query()
      expect(processed.json().rows.map((row) => row.productActionStatus).sort()).toEqual(['处理中', '已处理', '待处理'].sort())
    } finally {
      updateStatus.run('—', 'fail-1')
      updateStatus.run('pending_diagnosis', 'fail-3')
    }
  })

  it('概况统计 manual 优先（11-18 拍板：L1 分布/L2 聚合/趋势与列表同口径——人工修正后统计按修正类归）', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/cause-stats?startDate=2026-08-10&endDate=2026-08-11',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const data = res.json()
    // fail-2 组 AI 原判=业务冲突，人工修正=参数无效&校验失败——
    // ②产品×L1 分布须按修正类归（修正类出现、原判类退场）
    const eipRows = (data.byProductCause || []).filter((r) => r.productKey === 'eip')
    expect(eipRows.some((r) => r.l1 === '参数无效&校验失败')).toBe(true)
    expect(eipRows.some((r) => r.l1 === '业务冲突')).toBe(false)
    // ①facts.topCause（主要根因）同口径：修正后窗口内最高根因=参数无效&校验失败（缺口类 2 组不带 statusFilter 时占多，
    //   但 topCause 判定在 pendingOnly=1 下验证——只看待处理组，修正组是唯一待处理组）
    const r2 = await app.inject({
      method: 'GET', url: '/api/patrol/cause-stats?startDate=2026-08-10&endDate=2026-08-11&pendingOnly=1',
      headers: authHeader(),
    })
    const facts2 = r2.json().aiSummaryFacts || {}
    expect(facts2.topCause).toBe('参数无效&校验失败')
  })

  it('详情：诊断原文 + 处理字段', async () => {
    const groups = db.prepare(`SELECT * FROM api_patrol_failure_groups WHERE root_cause_l1='业务冲突'`).get()
    const res = await app.inject({
      method: 'GET', url: `/api/patrol/failures/groups/${groups.id}`,
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const data = res.json()
    expect(data.group).toBeTruthy()
    expect(data.diagnosis.finalConclusion).toContain('存在绑定关系')
    // 11-20 19:23 修复：rawCount 语义——seed 诊断 raw='{}'（非标准形态）→ null（行数未知，非 0）
    expect(data.diagnosisReport.directCause.rawCount).toBeNull()
  })

  // ── ②'经办人筛选 + 选项端点（11-17）──
  it('assignees 选项端点：DISTINCT 非空经办人 + 组数计数；空经办人不出现', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/assignees?startDate=2026-08-10&endDate=2026-08-11',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    // seedData 有 fanhaoyu（2 组）+ 一组空 assignee——空值必须被排除
    const names = rows.map((r) => r.assignee)
    expect(names).toContain('fanhaoyu')
    expect(names.every((n) => n && n.trim() !== '')).toBe(true)
    expect(rows.find((r) => r.assignee === 'fanhaoyu').count).toBe(2)
  })

  it('groups 经办人筛选（assignee 精确匹配）', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&assignee=fanhaoyu',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((r) => r.assignee === 'fanhaoyu')).toBe(true)
    // 无匹配经办人 → 空列表（非报错）
    const none = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&assignee=不存在的人',
      headers: authHeader(),
    })
    expect(none.json().rows).toHaveLength(0)
  })

  // ── ②''产品筛选 + 分产品计数（11-17）──
  it('product-counts 端点：双口径计数（接口行数/组数）', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/product-counts?startDate=2026-08-10&endDate=2026-08-11',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    const eip = rows.find((r) => r.key === 'eip')
    const slb = rows.find((r) => r.key === 'slb')
    // eip：stats 4 行（8-10 两行 + 8-11 两行）+ 孤行 8-12 不在窗口内；组 4（fail-1/2/3）
    expect(eip.interfaceCount).toBe(4)
    expect(eip.groupCount).toBe(3)
    // slb：stats 1 行 + 组 1
    expect(slb.interfaceCount).toBe(1)
    expect(slb.groupCount).toBe(1)
    // 零计数产品不出现
    expect(rows.some((r) => r.interfaceCount === 0 && r.groupCount === 0)).toBe(false)
  })

  it('interfaces 产品过滤：product=slb 只剩 slb 接口行', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/interfaces?startDate=2026-08-10&endDate=2026-08-11&product=slb',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    expect(rows.length).toBe(1)
    expect(rows[0].productKey).toBe('slb')
    expect(rows[0].apiPath).toBe('LOADBALANCER/CREATE')
    // 不带 product → 跨日合并后全量 3 行：广州3订购（2日合1）+ 济南绑定（2日合1）+ slb 1
    const all = await app.inject({
      method: 'GET', url: '/api/patrol/failures/interfaces?startDate=2026-08-10&endDate=2026-08-11',
      headers: authHeader(),
    })
    expect(all.json().rows.length).toBe(3)
  })

  it('groups 产品过滤：product=slb 只剩 slb 组', async () => {
    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups?startDate=2026-08-10&endDate=2026-08-11&product=slb',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    expect(rows.length).toBe(1)
    expect(rows[0].productKey).toBe('slb')
    expect(rows[0].firstRequestId).toBe('fail-s1')
  })

  // ── ③处理闭环 PATCH ──
  it('提交反馈 → 已处理 + 审计 before/after；暂存 → 处理中', async () => {
    const groups = db.prepare(`SELECT * FROM api_patrol_failure_groups WHERE root_cause_l1='业务冲突'`).get()
    // 提交
    const res1 = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${groups.id}`,
      headers: authHeader(),
      payload: {
        action: 'submit',
        rootCauseConfirmed: '属实',
        measureFeedback: '已排期 v1.2 修复',
        assignee: '张三',
      },
    })
    expect(res1.statusCode).toBe(200)
    expect(res1.json().group.productActionStatus).toBe('已处理')
    // 审计 before/after
    const { listAuditLogs } = await import('../audit.js')
    const entries = listAuditLogs(3).filter((e) => e.action === 'api_patrol.group_update')
    expect(entries.length).toBeGreaterThan(0)
    const detail = entries[0].detail
    expect(detail.before.productActionStatus).toBe('待处理')
    expect(detail.after.productActionStatus).toBe('已处理')
    expect(detail.groupId).toBe(groups.id)

    // 暂存
    const res2 = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${groups.id}`,
      headers: authHeader(),
      payload: { action: 'draft', measureFeedback: '部分更新' },
    })
    expect(res2.statusCode).toBe(200)
    expect(res2.json().group.productActionStatus).toBe('处理中')
  })

  it('不属实 → 必须填真实根因（校验拦截）', async () => {
    const groups = db.prepare(`SELECT * FROM api_patrol_failure_groups WHERE product_action_status='待处理' OR product_action_status='处理中' OR product_action_status='已处理'`).get()
    const res = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${groups.id}`,
      headers: authHeader(),
      payload: { action: 'submit', rootCauseConfirmed: '不属实' }, // 缺 realRootCause
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toContain('真实根因')
  })

  // ── ③b 手填举措同步进举措库（11-24 拍板：拉齐工单抽屉先例，api_patrol 档）──
  it('手填新建举措 → 建库（api_patrol 档）+ 组表回填 actionId；二次 PATCH 改内容 → 库同步更新', async () => {
    const group = db.prepare(`SELECT * FROM api_patrol_failure_groups WHERE first_request_id='fail-3'`).get()
    const { actionItemRepository } = await import('../actionItemRepository.js')

    // ① 手填新建（establishedAction 有值 + 无 actionId）→ 建库 + 回填
    const res1 = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${group.id}`,
      headers: authHeader(),
      payload: { action: 'submit', establishedAction: '退订前绑定关系预检', actionSchedule: '2026-12-01' },
    })
    expect(res1.statusCode).toBe(200)
    const after1 = res1.json().group
    expect(String(after1.actionId || '').trim()).not.toBe('')

    const created = actionItemRepository.getActionItem(String(after1.actionId))
    expect(created).toBeTruthy()
    expect(created.source).toBe('api_patrol')
    expect(created.content).toBe('退订前绑定关系预检')
    expect(created.status).toBe('in_progress')
    expect(created.scheduleAt).toBe('2026-12-01')

    // ② 幂等回查：组表 action_id 已回填（二次 PATCH 不再新建）
    const groupRow = db.prepare(`SELECT action_id FROM api_patrol_failure_groups WHERE id=?`).get(group.id)
    expect(String(groupRow.action_id || '').trim()).toBe(String(after1.actionId))

    // ③ 二次 PATCH 改内容 → 同步更新既有库记录（不新建）
    const res2 = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${group.id}`,
      headers: authHeader(),
      payload: { action: 'draft', establishedAction: '退订前绑定关系预检（增强版）', actionSchedule: '2026-12-15' },
    })
    expect(res2.statusCode).toBe(200)
    const updated = actionItemRepository.getActionItem(String(after1.actionId))
    expect(updated.content).toBe('退订前绑定关系预检（增强版）')
    expect(updated.scheduleAt).toBe('2026-12-15')
    // 未新建第二条（content 在 payload JSON 里——action_items 表无 content 列）
    const count = db.prepare(
      `SELECT COUNT(*) n FROM action_items WHERE payload LIKE '%退订前绑定关系预检%'`,
    ).get()
    expect(Number(count.n)).toBe(1)
  })

  // ── ③b-2 createProductKey 改选归属产品（12-14 C3 · V3 需求 1）──
  it('createProductKey：建库落所选产品；不传回退组产品（向后兼容）；同步分支改选修正既有归属', async () => {
    // 用 fail-s1 组（product_key='slb'）：builtin 目录并集内 key 有 eip/vpc——
    // 与组产品 slb 均不同，两步改选（vpc→eip）都有区分度且过 C5 并集校验。
    const group = db.prepare(`SELECT * FROM api_patrol_failure_groups WHERE first_request_id='fail-s1'`).get()
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const groupProductKey = String(group.product_key || '')
    expect(groupProductKey).toBe('slb')

    // ① 传 createProductKey=vpc（≠ 组 slb）→ 建库落所选产品（跨产品挂载）
    const res1 = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${group.id}`,
      headers: authHeader(),
      payload: {
        action: 'submit',
        establishedAction: '跨产品归属测试举措',
        actionSchedule: '2026-12-20',
        createProductKey: 'vpc',
      },
    })
    expect(res1.statusCode).toBe(200)
    const after1 = res1.json().group
    const created = actionItemRepository.getActionItem(String(after1.actionId))
    expect(created).toBeTruthy()
    expect(created.productKey).toBe('vpc')
    // 测试态 managed 目录未种子 → catalogProduct=null → productName 如实回退 key（生产态有目录名）
    expect(created.productName).toBe('vpc')
    // 组表产品列不动（组自身归属不变，只换举措归属）
    const groupRow1 = db.prepare(`SELECT product_key FROM api_patrol_failure_groups WHERE id=?`).get(group.id)
    expect(String(groupRow1.product_key || '')).toBe(groupProductKey)

    // ② 同步分支改选 eip（≠ 组 slb 也 ≠ ① 的 vpc）→ 既有举措归属修正（态③修正入口）
    const res2 = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${group.id}`,
      headers: authHeader(),
      payload: {
        action: 'draft',
        establishedAction: '跨产品归属测试举措（修正版）',
        actionSchedule: '2026-12-21',
        createProductKey: 'eip',
      },
    })
    expect(res2.statusCode).toBe(200)
    const updated = actionItemRepository.getActionItem(String(after1.actionId))
    expect(updated.content).toBe('跨产品归属测试举措（修正版）')
    expect(updated.productKey).toBe('eip')
    expect(updated.productName).toBe('eip')
  })

  it('createProductKey 并集外 key → 400（C5 服务端并集校验）', async () => {
    const group = db.prepare(`SELECT * FROM api_patrol_failure_groups WHERE first_request_id='fail-2'`).get()
    // fail-2 组在前序用例已建举措——用改选路径测 400（并集外 key bogus_off）
    const res = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${group.id}`,
      headers: authHeader(),
      payload: {
        action: 'draft',
        establishedAction: '并集外 key 校验举措',
        createProductKey: 'bogus_off',
      },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toContain('不在分析范围')
  })

  // ── ③c 历史 pending 转待处理端点（11-20 15:09 拍板）──
  it('trapped-pending：今日诊断转出的历史待处理组返回；报告日内/无今日诊断/非待处理组排除；清诊断后空', async () => {
    // seed 态：fail-2（业务冲突·待处理·2026-08-11 历史日期）有 success 诊断但 diagnosed_at='t'（非今日）→ 不返回
    const res0 = await app.inject({
      method: 'GET', url: '/api/patrol/failures/trapped-pending',
      headers: authHeader(),
    })
    expect(res0.statusCode).toBe(200)
    expect(res0.json().rows).toEqual([])       // 无今日诊断——空（改前红：判定漏 diagnoses 锚点会带出 fail-2）

    // 构造 trapped 场景：fail-2（前序用例已流转为「处理中」）重置回「待处理」+ 追加今日 success 诊断；
    // fail-1（'—' 状态）加今日诊断（非待处理→排除）
    db.prepare(`UPDATE api_patrol_failure_groups SET product_action_status='待处理' WHERE first_request_id='fail-2'`).run()
    const g2 = db.prepare(`SELECT id FROM api_patrol_failure_groups WHERE first_request_id='fail-2'`).get()
    const g1 = db.prepare(`SELECT id FROM api_patrol_failure_groups WHERE first_request_id='fail-1'`).get()
    // 今日诊断时间戳：必须与路由 SQL 的 date('now','localtime') 同口径（本地日期）——
    // new Date().toISOString() 是 UTC，CST 00:00-08:00 期间日期比本地早一天 → JOIN 不中（11-21 跨午夜红实锤）
    const now = new Date()
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const todayIso = `${localDate}T${now.toISOString().slice(11)}`
    const insDiag = db.prepare(`
      INSERT INTO api_patrol_diagnoses
        (failure_group_id, request_id, status, tool_name, mcp_raw_response, final_conclusion, root_cause_l1, root_cause_l2, root_cause_source, diagnosed_at)
      VALUES (?, ?, 'success', 'log_search', '{}', '结论', '业务冲突', '绑定关系未解除', 'llm', ?)
    `)
    insDiag.run(g2.id, 'fail-2', todayIso)
    insDiag.run(g1.id, 'fail-1', todayIso)    // fail-1 是 '—'——今日诊断但不待处理，须排除
    // 另插一个「报告日内待处理组 + 今日诊断」——group_date=今日 → 不 trapped（日期窗口内属正常流转）
    db.prepare(`
      INSERT INTO api_patrol_failure_groups
        (group_date, product_key, pool_name, api_path, metric_name, user_name,
         first_request_id, first_request_time, pre_compress_count, suppressed_request_ids,
         customer_type, root_cause_l1, root_cause_l2, product_action_status, assignee, created_at, updated_at)
      VALUES (date('now','localtime'), 'eip', '华南-广州3', '/acl/v3/floatingip/bind', '绑定', 'u9',
              'fail-today', 't', 1, '[]', '', '业务冲突', '绑定关系未解除', '待处理', null, 't', 't')
    `).run()
    const gToday = db.prepare(`SELECT id FROM api_patrol_failure_groups WHERE first_request_id='fail-today'`).get()
    insDiag.run(gToday.id, 'fail-today', todayIso)

    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/trapped-pending',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const data = res.json()
    expect(data.count).toBe(1)                // 只有 fail-2（fail-1 非'待处理'、fail-today 日期=今日）
    expect(data.rows).toHaveLength(1)
    const row = data.rows[0]
    expect(row.firstRequestId).toBe('fail-2')
    expect(row.productName).toBeTruthy()      // productName 解析（目录回退 key）
    expect(row.groupDate).toBe('2026-08-11')
    expect(row.preCompressCount).toBe(1)
    expect(row.poolName).toBe('华南-广州3')

    // 负例：清今日诊断 → 空（次日自动消失语义——判定锚定 diagnoses 今日 success）
    db.prepare(`DELETE FROM api_patrol_diagnoses WHERE diagnosed_at = ?`).run(todayIso)
    const res2 = await app.inject({
      method: 'GET', url: '/api/patrol/failures/trapped-pending',
      headers: authHeader(),
    })
    expect(res2.statusCode).toBe(200)
    expect(res2.json().rows).toEqual([])
  })

  // ── ③d 处理豁免白名单（11-21 10:38 拍板：精确组合豁免配置资产）──
  it('action-exemptions：GET 全员读 + PUT manageTags 门控红绿 + 重复组合 400', async () => {
    const { clearPatrolActionExemptionsCache } = await import('../patrolActionExemptions.js')
    clearPatrolActionExemptionsCache()
    // GET（view 权限）——种子规则可见（migration 式写入 cmic_sim×L7POLICY/CREATE）
    const res1 = await app.inject({
      method: 'GET', url: '/api/patrol/action-exemptions',
      headers: authHeader(),
    })
    expect(res1.statusCode).toBe(200)
    const rules = res1.json().rules
    expect(Array.isArray(rules)).toBe(true)
    // PUT 新增规则（admin 有 manageTags）
    const res2 = await app.inject({
      method: 'PUT', url: '/api/patrol/action-exemptions',
      headers: authHeaderJson(),
      payload: { rules: [...rules, { id: 'rule-t', userName: 'userX', apiPath: '/api/x', note: '测试', enabled: true, createdAt: 't' }] },
    })
    expect(res2.statusCode).toBe(200)
    expect(res2.json().rules.some((r) => r.userName === 'userX')).toBe(true)
    // 重复组合 400（同 userName×apiPath）
    const res3 = await app.inject({
      method: 'PUT', url: '/api/patrol/action-exemptions',
      headers: authHeaderJson(),
      payload: { rules: [
        { id: 'a', userName: 'userX', apiPath: '/api/x', enabled: true },
        { id: 'b', userName: 'userX', apiPath: '/api/x', enabled: true },
      ] },
    })
    expect(res3.statusCode).toBe(400)
    expect(res3.json().error).toContain('重复规则')
    // viewer（无 manageTags）PUT → 403（权限红绿）
    const { createUser: createViewer } = await import('../users.js')
    const { signAccessToken: signViewer } = await import('../auth.js')
    const viewer = await createViewer({ username: 'exempt_viewer', password: 'ViewerPass12345!', team: '综合管理组', role: 'viewer' })
    const res4 = await app.inject({
      method: 'PUT', url: '/api/patrol/action-exemptions',
      headers: { authorization: `Bearer ${signViewer(viewer)}`, 'content-type': 'application/json' },
      payload: { rules: [] },
    })
    expect(res4.statusCode).toBe(403)
    // 清理：恢复种子态（防泄漏到前序后跑用例）
    clearPatrolActionExemptionsCache()
  })

  // ── ③b 处理闭环权限（11-20 拍板：manageTags → editRecord）──
  it('partial_editor 可提交处理反馈；viewer 403（editRecord 门控红绿）', async () => {
    const { createUser: createUser2 } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const groups = db.prepare(`SELECT * FROM api_patrol_failure_groups LIMIT 1`).get()
    expect(groups).toBeTruthy() // 权限验证不依赖起始状态——draft 直接置「处理中」；前序用例已消费种子组

    // partial_editor（无 manageTags、有 editRecord）→ 200：证明门控已从 manageTags 收敛
    const pe = await createUser2({ username: 'patrol_query_pe', password: 'PePass12345!', team: '综合管理组', role: 'partial_editor' })
    const peRes = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${groups.id}`,
      headers: { authorization: `Bearer ${signAccessToken(pe)}` },
      payload: { action: 'draft', measureFeedback: '部分编辑暂存', assignee: '部分编辑' },
    })
    expect(peRes.statusCode).toBe(200)
    expect(peRes.json().group.productActionStatus).toBe('处理中')

    // viewer（无 editRecord）→ 403
    const viewer = await createUser2({ username: 'patrol_query_viewer', password: 'ViewerPass12345!', team: '综合管理组', role: 'viewer' })
    const viewerRes = await app.inject({
      method: 'PATCH', url: `/api/patrol/failures/groups/${groups.id}`,
      headers: { authorization: `Bearer ${signAccessToken(viewer)}` },
      payload: { action: 'draft', measureFeedback: '查看者不应成功' },
    })
    expect(viewerRes.statusCode).toBe(403)
  })

  // ── ⑤来源失败组反查（12-15 E2 · 需求5：举措抽屉按 actionId 反查关联组）──
  it('by-action 反查：多失败组指同一举措全量返回；无命中空数组', async () => {
    // 种两只同 actionId 组（多组指同一举措是正常形态——E1 带回场景）
    const ins = db.prepare(`
      INSERT INTO api_patrol_failure_groups
        (group_date, product_key, pool_name, api_path, metric_name, user_name,
         first_request_id, first_request_time, pre_compress_count, suppressed_request_ids,
         customer_type, product_action_status, action_id, established_action, action_schedule,
         assignee, created_at, updated_at)
      VALUES (?, 'eip', '华南-广州3', ?, '绑定', ?, ?, 't', 1, '[]', '', '已处理', ?, ?, ?, null, 't', 't')
    `)
    ins.run('2026-08-20', '/e2/a', 'uE2a', 'fwd-a', 'act-e2-001', 'E2 反查举措', '2026-09-01')
    ins.run('2026-08-21', '/e2/b', 'uE2b', 'fwd-b', 'act-e2-001', 'E2 反查举措', '2026-09-01')

    const res = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups/by-action/act-e2-001',
      headers: authHeader(),
    })
    expect(res.statusCode).toBe(200)
    const rows = res.json().rows
    expect(rows).toHaveLength(2)
    expect(rows.map((r) => r.firstRequestId)).toEqual(['fwd-b', 'fwd-a']) // 日期倒序
    expect(rows[0]).toMatchObject({
      productKey: 'eip',
      apiPath: '/e2/b',
      productActionStatus: '已处理',
      establishedAction: 'E2 反查举措',
      actionSchedule: '2026-09-01',
    })
    // 响应不带 actionId（调用方已知归属，重复字段无消费面）
    expect(rows[0]).not.toHaveProperty('actionId')

    // 无命中 → 空数组非 404（抽屉空态按「无关联」渲染）
    const miss = await app.inject({
      method: 'GET', url: '/api/patrol/failures/groups/by-action/no-such-action',
      headers: authHeader(),
    })
    expect(miss.statusCode).toBe(200)
    expect(miss.json().rows).toEqual([])
  })
})

/** 种子数据：单日+跨日 stats/requests/groups/diagnoses 完整场景 */
function seedData() {
  const insertStat = db.prepare(`
    INSERT INTO api_patrol_stats
      (stat_date, product_key, pool_name, metric_name, api_path, biz_type, success_rate,
       duration_normal_ratio, avg_duration, created_at, updated_at)
    VALUES (?, 'eip', ?, ?, ?, ?, ?, ?, ?, 't', 't')
  `)
  // 8月10日：订购 88.89（重算对拍）+ 绑定 96.72；8月11日：订购 50 + 绑定 100（跨日 Σ）
  insertStat.run('2026-08-10', '华南-广州3', '订购', '/customer/v3/order/create/floatingip', '订购', 88.89, 87.5, '29.27s')
  insertStat.run('2026-08-10', '华东-济南', '绑定', '/acl/v3/floatingip/bind', '绑定', 96.72, null, null)
  insertStat.run('2026-08-11', '华南-广州3', '订购', '/customer/v3/order/create/floatingip', '订购', 50, 90, '30.00s')
  insertStat.run('2026-08-11', '华东-济南', '绑定', '/acl/v3/floatingip/bind', '绑定', 100, null, null)
  // 孤行：当日无明细
  insertStat.run('2026-08-12', '华南-广州3', '续订', '/customer/v3/order/renew', '续订', 99.0, null, null)
  // 11-17 产品筛选对照：slb 一条 stats + 一个组（对照产品）。
  // 注意：insertStat 写死 product_key='eip'——slb 行必须独立 INSERT，别复用。
  db.prepare(`
    INSERT INTO api_patrol_stats
      (stat_date, product_key, pool_name, metric_name, api_path, biz_type, success_rate,
       duration_normal_ratio, avg_duration, created_at, updated_at)
    VALUES ('2026-08-10', 'slb', '华北-北京3', '负载均衡', 'LOADBALANCER/CREATE', '订购', 80, null, null, 't', 't')
  `).run()
  db.prepare(`
    INSERT INTO api_patrol_failure_groups
      (group_date, product_key, pool_name, api_path, metric_name, user_name,
       first_request_id, first_request_time, pre_compress_count, suppressed_request_ids,
       customer_type, root_cause_l1, root_cause_l2, product_action_status, assignee, created_at, updated_at)
    VALUES ('2026-08-11', 'slb', '华北-北京3', 'LOADBALANCER/CREATE', '负载均衡', 'userS', 'fail-s1', '2026-08-11 12:00:00', 1, '[]', '', null, null, 'pending_diagnosis', null, 't', 't')
  `).run()

  const insertReq = db.prepare(`
    INSERT INTO api_patrol_requests
      (request_date, pool_name, product_key, request_id, api_path, user_id, user_name,
       is_success, request_time, created_at)
    VALUES (?, '华南-广州3', 'eip', ?, '/customer/v3/order/create/floatingip', 'u1', 'YDY15292250571', ?, ?, 't')
  `)
  // 8月10日：8 成功 1 失败
  for (let i = 0; i < 8; i++) insertReq.run('2026-08-10', `ok-${i}`, 1, `2026-08-10 10:0${i}:00`)
  insertReq.run('2026-08-10', 'fail-1', 0, '2026-08-10 19:51:30')
  // 8月11日：1 失败
  insertReq.run('2026-08-11', 'fail-2', 0, '2026-08-11 09:00:00')

  // groups：3 组（2 个已诊断 + 1 未诊断）；11-17 经办人筛选：fail-1/fail-2=fanhaoyu、fail-3 空（选项端点须排除空值）
  const insertGroup = db.prepare(`
    INSERT INTO api_patrol_failure_groups
      (group_date, product_key, pool_name, api_path, metric_name, user_name,
       first_request_id, first_request_time, pre_compress_count, suppressed_request_ids,
       customer_type, root_cause_l1, root_cause_l2, product_action_status, assignee, created_at, updated_at)
    VALUES (?, 'eip', '华南-广州3', '/customer/v3/order/create/floatingip', ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 't', 't')
  `)
  insertGroup.run('2026-08-10', '订购', 'YDY15292250571',
    'fail-1', '2026-08-10 19:51:30', 1, '[]', '诊断能力缺口', '日志缺失/无数据', '—', 'fanhaoyu')
  insertGroup.run('2026-08-11', '订购', 'YDY15292250571',
    'fail-2', '2026-08-11 09:00:00', 1, '[]', '业务冲突', '绑定关系未解除', '待处理', 'fanhaoyu')
  insertGroup.run('2026-08-11', '订购', 'other-user',
    'fail-3', '2026-08-11 10:00:00', 1, '[]', null, null, 'pending_diagnosis', null)
  // 为未诊断组补 requests 行（fail-3）
  insertReq.run('2026-08-11', 'fail-3', 0, '2026-08-11 10:00:00')

  const insertDiag = db.prepare(`
    INSERT INTO api_patrol_diagnoses
      (failure_group_id, request_id, status, tool_name, mcp_raw_response, final_conclusion,
       root_cause_l1, root_cause_l2, diagnosed_at)
    VALUES (?, ?, 'success', 'log_search', '{}', ?, ?, ?, 't')
  `)
  const g2 = db.prepare(`SELECT id FROM api_patrol_failure_groups WHERE root_cause_l1='业务冲突'`).get()
  insertDiag.run(g2.id, 'fail-2', '存在绑定关系需先解绑再退订', '业务冲突', '绑定关系未解除')

  // 11-18 人工修正种子：fail-2 组被人工修正为「参数无效&校验失败/传参缺失」——
  // 概况统计（L1 分布/L2 聚合/趋势）须 manual 优先（同源判定纪律——与列表/抽屉同口径）
  db.prepare(`UPDATE api_patrol_failure_groups SET root_cause_l1_manual='参数无效&校验失败', root_cause_l2_manual='传参缺失' WHERE id=?`).run(g2.id)
}
