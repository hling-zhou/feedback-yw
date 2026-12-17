/**
 * 竞对保障·数据不一致清理——路由守卫测试（设计 §3.2 + §5 T3 行）。
 * 覆盖：权限矩阵（viewer 403 / editor manageTags / admin reset / import 权限）、
 * 不可改判状态机（非 pending PATCH 409）、reset 唯一回边、
 * email-config 脱敏回显（授权码不回明文）、import 备用通道（base64 xlsx）。
 * 惯例对齐 patrolEmailIngestion.route.test.js：env 先行 + 动态 import + 真走 requirePermission。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-dirty-data-route-'))
process.env.AUTH_DATABASE_PATH = path.join(TMP_DIR, 't.db')
process.env.SERVER_DATA_DIR = TMP_DIR
process.env.JWT_SECRET = 'test-jwt-secret-for-dirty-data-route'

const sqliteMod = await import('../db.js').catch(() => null)
const sqliteAvailable = Boolean(sqliteMod?.getDb)
const { getDb, closeDb } = sqliteAvailable
  ? /** @type {typeof import('../db.js')} */ (sqliteMod)
  : /** @type {any} */ ({})

describe.skipIf(!sqliteAvailable)('竞对保障数据不一致清理 路由守卫', () => {
  /** @type {import('fastify').FastifyInstance | null} */
  let app = null
  let adminToken = ''
  let editorToken = ''
  let viewerToken = ''
  /** @type {any} */ let repo = null

  const auth = (token) => ({ authorization: `Bearer ${token}` })

  beforeAll(async () => {
    getDb()
    const { initBusinessSchema } = await import('../businessDb.js')
    initBusinessSchema()
    const { createUser } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const admin = await createUser({ username: 't_admin', password: 'AdminPass12345!', team: '综合管理组', role: 'admin' })
    const editor = await createUser({ username: 't_editor', password: 'EditorPass12345!', team: '综合管理组', role: 'editor' })
    const viewer = await createUser({ username: 't_viewer', password: 'ViewerPass12345!', team: '综合管理组', role: 'viewer' })
    adminToken = signAccessToken(admin)
    editorToken = signAccessToken(editor)
    viewerToken = signAccessToken(viewer)

    const Fastify = (await import('fastify')).default
    const { registerAuthHooks } = await import('../middleware.js')
    const { registerDirtyDataRoutes } = await import('./dirtyData.js')
    app = Fastify({ logger: false })
    registerAuthHooks(app)
    registerDirtyDataRoutes(app)
    await app.ready()

    repo = await import('../dirtyDataRepository.js')
    // 12-12 过滤器上线：路由测试 xlsx 路径（经路由无法传 meta）所需账号统一入清单；
    // makeInput 种子路径显式传 filterByWatched:false（用例①②③语义 = 过滤无关的优先级/状态机）
    repo.saveDirtyWatchedAccounts({
      high: ['route_h', 'csb_zhuanxiang_test_yuyun2'],
      medium: [],
      low: [],
    })
    // mock IMAP（空邮件——路由测试不重数据链路）
    const ingestion = await import('../dirtyDataEmailIngestion.js')
    ingestion.setImapClientFactory(() => ({
      connect: async () => {},
      searchAndFetch: async () => [],
      logout: async () => {},
    }))
    // mock SMTP（防 send-test 真发）
    const smtp = await import('../mail/smtp.js')
    smtp.setMailTransportFactory(() => ({
      sendMail: async () => ({ messageId: 'mock-route' }),
    }))
  })

  afterAll(async () => {
    await app?.close()
    closeDb()
  })

  /** @returns {import('../dirtyDataRepository.js').DirtyRecordInput} */
  const makeInput = (overrides = {}) => ({
    poolId: 'CIDC-RP-45', group: '2',
    type: overrides.mainType || '网络', mainType: overrides.mainType || '网络',
    resid: overrides.resid, resname: `Subnet_${overrides.resid}`,
    reason: overrides.reason || 'evn_beier_resource不一致',
    userName: overrides.userName || 'route_x', userId: `CIDC-U-${overrides.resid}`,
    resourceCreateTime: '2026-11-30 13:38:47',
    customerName: '中移苏研-测试组', customerId: 'CIDC-A-86d4',
    poolName: '广西-南宁3', region: '省级', raw: {},
  })

  /** 种 1 条待处理记录并返回 id（12-12 过滤器：种子路径显式关过滤——用例语义为过滤无关行为）。 */
  const seedOne = async (resid) => {
    const r = repo.insertDirtyRecords([makeInput({ resid })], { filterByWatched: false })
    expect(r.inserted).toBe(1)
    const listed = await app.inject({ method: 'GET', url: '/api/dirty-data/records?pageSize=200', headers: auth(adminToken) })
    const item = listed.json().items.find((x) => x.resid === resid)
    return item.id
  }

  it('① records/stats 详情查询：viewer 可读；records 列表带 priority/product 动态字段', async () => {
    // 12-12 方案 1：读视图过滤——路由用例所有种子账号入清单（route_x 显式低组，排序断言不变）
    repo.saveDirtyWatchedAccounts({ high: ['route_h', 'csb_zhuanxiang_test_yuyun2'], medium: [], low: ['route_x'] })
    repo.insertDirtyRecords([
      makeInput({ resid: 'rt-1', userName: 'route_h', mainType: '网络' }),
      makeInput({ resid: 'rt-2', userName: 'route_x', mainType: '专线' }),
    ], { filterByWatched: false })
    const res = await app.inject({ method: 'GET', url: '/api/dirty-data/records?pageSize=50', headers: auth(viewerToken) })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.total).toBe(2)
    const high = body.items.find((x) => x.resid === 'rt-1')
    expect(high.priority).toBe('high')
    expect(high.product).toBe('虚拟私有云')
    // 排序：高优先级在前
    expect(body.items[0].resid).toBe('rt-1')

    // stats：viewer 可读，含 latestPushedAt
    const stats = await app.inject({ method: 'GET', url: '/api/dirty-data/stats', headers: auth(viewerToken) })
    expect(stats.statusCode).toBe(200)
    const sb = stats.json()
    expect(sb.stats.total).toBe(2)
    expect(sb.stats.byPriorityStatus.high.unassessed).toBe(1)
    expect(sb.latestPushedAt).toBeTruthy()

    // 详情
    const detail = await app.inject({ method: 'GET', url: `/api/dirty-data/records/${high.id}`, headers: auth(viewerToken) })
    expect(detail.statusCode).toBe(200)
    expect(detail.json().record.resid).toBe('rt-1')

    // 不存在 → 404
    const miss = await app.inject({ method: 'GET', url: '/api/dirty-data/records/99999', headers: auth(viewerToken) })
    expect(miss.statusCode).toBe(404)
  })

  it('② 两段式处理（editRecord）：editor 可评估+反馈；viewer 403；非法值 400；必填校验', async () => {
    const id = await seedOne('rt-fb')
    // viewer 无 editRecord → 403（评估与结果同码门控）
    const v = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/status`, headers: auth(viewerToken), payload: { status: 'cleaned' } })
    expect(v.statusCode).toBe(403)
    // 非法 status
    const bad = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/status`, headers: auth(editorToken), payload: { status: 'pending' } })
    expect(bad.statusCode).toBe(400)
    // 12-09 两段式：未评估直接反馈结果 → 409（须先评估纳入）
    const premature = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/status`, headers: auth(editorToken), payload: { status: 'cleaned' } })
    expect(premature.statusCode).toBe(409)
    expect(premature.json().error).toContain('尚未评估')
    // 非法 decision → 400
    const badAssess = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/assess`, headers: auth(editorToken), payload: { decision: 'xxx' } })
    expect(badAssess.statusCode).toBe(400)
    // 不予清理必填备注 → 400
    const ignoreNoNote = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/assess`, headers: auth(editorToken), payload: { decision: 'ignore' } })
    expect(ignoreNoNote.statusCode).toBe(400)
    // editor 评估纳入 → 200，状态仍 pending + assess_decision=include
    const assess = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/assess`, headers: auth(editorToken), payload: { decision: 'include', note: '需要清理，需要账号负责人授权。' } })
    expect(assess.statusCode).toBe(200)
    expect(assess.json().record.assess_decision).toBe('include')
    expect(assess.json().record.status).toBe('pending')
    // editor 正常反馈结果 → 审计落库
    const ok = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/status`, headers: auth(editorToken), payload: { status: 'cleaned', note: '已完成清理' } })
    expect(ok.statusCode).toBe(200)
    const rec = ok.json().record
    expect(rec.status).toBe('cleaned')
    expect(rec.status_updated_by).toBe('t_editor')
    expect(rec.status_updated_at).toBeTruthy()
    expect(rec.status_note).toBe('已完成清理')
    const audit = getDb().prepare("SELECT COUNT(*) c FROM audit_log WHERE action='competitor_dirty.record_status_update'").get()
    expect(/** @type {any} */ (audit).c).toBe(1)
  })

  it('③ 不可改判状态机：已反馈再 PATCH → 409；admin reset 唯一回边（清评估段）', async () => {
    const id = await seedOne('rt-409')
    // 两段式：先评估纳入（uncleanable 必填备注）
    const assess = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/assess`, headers: auth(editorToken), payload: { decision: 'include' } })
    expect(assess.statusCode).toBe(200)
    // 无备注 uncleanable → 400
    const noNote = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/status`, headers: auth(editorToken), payload: { status: 'uncleanable' } })
    expect(noNote.statusCode).toBe(400)
    const first = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/status`, headers: auth(editorToken), payload: { status: 'uncleanable', note: '负责人离职无人授权' } })
    expect(first.statusCode).toBe(200)
    // 已反馈再反馈（editor 也含 editRecord）→ 409
    const again = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/status`, headers: auth(editorToken), payload: { status: 'cleaned' } })
    expect(again.statusCode).toBe(409)
    expect(again.json().error).toContain('不可改判')
    // editor 不可 reset → 403（requireAdmin 硬门控）
    const e = await app.inject({ method: 'POST', url: `/api/dirty-data/records/${id}/reset`, headers: auth(editorToken) })
    expect(e.statusCode).toBe(403)
    // admin reset → 回 pending 未评估，操作人/时间/评估段全清
    const reset = await app.inject({ method: 'POST', url: `/api/dirty-data/records/${id}/reset`, headers: auth(adminToken) })
    expect(reset.statusCode).toBe(200)
    const rec = reset.json().record
    expect(rec.status).toBe('pending')
    expect(rec.status_updated_by).toBe('')
    expect(rec.assess_decision).toBeNull()
    expect(rec.assess_by).toBe('')
    // pending 再 reset → 409（无需重置）
    const resetAgain = await app.inject({ method: 'POST', url: `/api/dirty-data/records/${id}/reset`, headers: auth(adminToken) })
    expect(resetAgain.statusCode).toBe(409)
  })

  it('④ email-config 脱敏：GET 不回授权码明文；POST 空授权码=不变更；viewer 可读 config', async () => {
    // admin 写入授权码
    const save = await app.inject({
      method: 'POST', url: '/api/dirty-data/email-config', headers: auth(editorToken),
      payload: { enabled: true, imapAuthCode: 'route-secret-code' },
    })
    expect(save.statusCode).toBe(200)
    // viewer GET：imapUser 部分脱敏 + authCodeConfigured 标志 + 无授权码明文
    const res = await app.inject({ method: 'GET', url: '/api/dirty-data/email-config', headers: auth(viewerToken) })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.imapUser).toMatch(/^z\*{3}@/)
    expect(body.authCodeConfigured).toBe(true)
    expect(JSON.stringify(body)).not.toContain('route-secret-code')
    // POST 留空授权码 → 保留原值
    const keep = await app.inject({
      method: 'POST', url: '/api/dirty-data/email-config', headers: auth(editorToken),
      payload: { enabled: false, imapAuthCode: '' },
    })
    expect(keep.statusCode).toBe(200)
    const c2 = repo.readDirtyEmailConfig()
    expect(c2.imapAuthCode).toBe('route-secret-code')
    expect(c2.enabled).toBe(false)
    // viewer POST → 403（manageTags）
    const v = await app.inject({ method: 'POST', url: '/api/dirty-data/email-config', headers: auth(viewerToken), payload: { enabled: true } })
    expect(v.statusCode).toBe(403)
  })

  it('⑤ fetch 手动拉取（12-10 收紧为 admin 专属）：editor/viewer 403；admin 可触发 no-op 拉取', async () => {
    const e = await app.inject({ method: 'POST', url: '/api/dirty-data/email-ingestion/fetch', headers: auth(editorToken), payload: { force: true } })
    expect(e.statusCode).toBe(403)
    // 页头双时间（12-17 拍板）基线：拉取前的「最近新增记录时间」（前面用例已入库记录，故非空）
    const before = (await app.inject({ method: 'GET', url: '/api/dirty-data/stats', headers: auth(viewerToken) })).json()
    const a = await app.inject({ method: 'POST', url: '/api/dirty-data/email-ingestion/fetch', headers: auth(adminToken), payload: { force: true } })
    expect(a.statusCode).toBe(200)
    const body = a.json()
    expect(body).toHaveProperty('matchedMails')
    expect(body).toHaveProperty('totalInserted')
    // 页头双时间（12-17 拍板）：拉取状态真实落库后，stats 接口须透出「最近一次拉取时间 + 结果」——
    // mock IMAP 返回空邮件 → 无单封错误 → lastResult 'ok'；本次拉取无新增 → latestPushedAt 与拉取前一致
    // （这正是页头并列两个时间的理由：拉取时间照常更新，新增记录时间不动）
    const st = await app.inject({ method: 'GET', url: '/api/dirty-data/stats', headers: auth(viewerToken) })
    expect(st.statusCode).toBe(200)
    const sb = st.json()
    expect(sb.lastFetchAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    expect(sb.lastFetchResult).toBe('ok')
    expect(sb.latestPushedAt).toBe(before.latestPushedAt)
    expect(sb.latestPushedAt).toBeTruthy()
    const v = await app.inject({ method: 'POST', url: '/api/dirty-data/email-ingestion/fetch', headers: auth(viewerToken), payload: {} })
    expect(v.statusCode).toBe(403)
    // email-status（view）
    const status = await app.inject({ method: 'GET', url: '/api/dirty-data/email-status', headers: auth(viewerToken) })
    expect(status.statusCode).toBe(200)
    expect(status.json()).toHaveProperty('state')
  })

  it('⑥ watched-accounts / type-product-map：editor 可写；viewer 只读 403 写', async () => {
    const w = await app.inject({
      method: 'POST', url: '/api/dirty-data/watched-accounts', headers: auth(editorToken),
      payload: { high: ['w_a'], medium: ['w_b'], low: ['w_c'] },
    })
    expect(w.statusCode).toBe(200)
    expect(w.json()).toEqual({ high: ['w_a'], medium: ['w_b'], low: ['w_c'] })
    const v = await app.inject({ method: 'POST', url: '/api/dirty-data/watched-accounts', headers: auth(viewerToken), payload: { high: [] } })
    expect(v.statusCode).toBe(403)
    // map
    const m = await app.inject({
      method: 'POST', url: '/api/dirty-data/type-product-map', headers: auth(editorToken),
      payload: { 网络: '虚拟私有云', version: 'hacked' },
    })
    expect(m.statusCode).toBe(200)
    const map = m.json()
    expect(map['网络']).toBe('虚拟私有云')
    expect(map).not.toHaveProperty('version')
    const mv = await app.inject({ method: 'POST', url: '/api/dirty-data/type-product-map', headers: auth(viewerToken), payload: {} })
    expect(mv.statusCode).toBe(403)
  })

  it('⑦ report-config 读写 + 发送测试（manageTags）', async () => {
    const save = await app.inject({
      method: 'POST', url: '/api/dirty-data/report-config', headers: auth(editorToken),
      payload: { enabled: false, groupIds: ['g1'], channelId: 'ch1', includeQuiet: true },
    })
    expect(save.statusCode).toBe(200)
    expect(save.json().config.enabled).toBe(false)
    const read = await app.inject({ method: 'GET', url: '/api/dirty-data/report-config', headers: auth(viewerToken) })
    expect(read.statusCode).toBe(200)
    expect(read.json().config.channelId).toBe('ch1')
    // 发送测试：enabled=false → skipped=disabled 不真发
    const send = await app.inject({ method: 'POST', url: '/api/dirty-data/report-config/send-test', headers: auth(editorToken), payload: {} })
    expect(send.statusCode).toBe(200)
    expect(send.json().skipped).toBe('disabled')
    const v = await app.inject({ method: 'POST', url: '/api/dirty-data/report-config', headers: auth(viewerToken), payload: { enabled: true } })
    expect(v.statusCode).toBe(403)
  })

  it('⑧ import 备用通道（12-10 收紧为 admin 专属）：editor/viewer 403；admin 上传 base64 xlsx 入库去重', async () => {
    // ⑥ 曾把清单覆盖为 w_a/w_b/w_c —— xlsx 路径用例自带清单，不依赖用例执行顺序
    repo.saveDirtyWatchedAccounts({ high: ['csb_zhuanxiang_test_yuyun2'], medium: [], low: [] })
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    const rows = [
      { pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid: 'imp-1', resname: 'Subnet_imp-1', reason: 'r1', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', bcop_openstack_create_time: '2026-11-30 13:38:47' },
      // 12-10 A′ 键改版：4 段键（pool|resid|resname|type）——reason/ct/user_id 任一变 → 仍同键
      // （hed3 实证：ct 一有一空判不同键 → 双行；reason 4 天内「已删除」→「;」）
      { pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid: 'imp-1', resname: 'Subnet_imp-1', reason: '已删除', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', bcop_openstack_create_time: '2026-11-30 13:38:47' },
      { pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid: 'imp-1', resname: 'Subnet_imp-1', reason: '已删除', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: '', bcop_openstack_create_time: null },
      { pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid: 'imp-2', resname: 'Subnet_imp-2', reason: 'r2', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', bcop_openstack_create_time: '2026-12-01 09:00:00' },
    ]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'data')
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
    const fileBase64 = buf.toString('base64')

    // viewer 403；editor 12-10 起同样 403（收紧：数据入口 = admin 专属）
    const v = await app.inject({ method: 'POST', url: '/api/dirty-data/import', headers: auth(viewerToken), payload: { fileBase64, filename: 'd.xlsx' } })
    expect(v.statusCode).toBe(403)
    const e = await app.inject({ method: 'POST', url: '/api/dirty-data/import', headers: auth(editorToken), payload: { fileBase64, filename: 'd.xlsx' } })
    expect(e.statusCode).toBe(403)
    // admin → 去重：4 行 2 键（A′：reason/ct/user_id 不同也算同键）→ inserted 2 skipped 2（其中 1 命中合并）
    const ok = await app.inject({ method: 'POST', url: '/api/dirty-data/import', headers: auth(adminToken), payload: { fileBase64, filename: 'd.xlsx' } })
    expect(ok.statusCode).toBe(200)
    const body = ok.json()
    expect(body.total).toBe(4)
    expect(body.inserted).toBe(2)
    expect(body.skipped).toBe(2)
    // 审计
    const audit = getDb().prepare("SELECT COUNT(*) c FROM audit_log WHERE action='competitor_dirty.manual_import'").get()
    expect(/** @type {any} */ (audit).c).toBe(1)
    // 重复导入同文件 → 全 skipped（4 行；全空/同值 → merged 0）
    const again = await app.inject({ method: 'POST', url: '/api/dirty-data/import', headers: auth(adminToken), payload: { fileBase64, filename: 'd.xlsx' } })
    expect(again.json()).toMatchObject({ inserted: 0, skipped: 4 })
    // 非法：缺 fileBase64 / 非 xlsx 文件名
    const noBody = await app.inject({ method: 'POST', url: '/api/dirty-data/import', headers: auth(adminToken), payload: { filename: 'd.xlsx' } })
    expect(noBody.statusCode).toBe(400)
    const badExt = await app.inject({ method: 'POST', url: '/api/dirty-data/import', headers: auth(adminToken), payload: { fileBase64: buf.toString('base64'), filename: 'd.txt' } })
    expect(badExt.statusCode).toBe(400)
  })

  it('⑨ 评估回传导入（editRecord 权限，12-09 链式）：复合值前缀归一 + 防改判 + viewer 403', async () => {
    repo.saveDirtyWatchedAccounts({ high: ['csb_zhuanxiang_test_yuyun2'], medium: [], low: [] })
    const XLSX = await import('xlsx')
    const mkRow = (resid, assess) => ({
      pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid, resname: `Subnet_${resid}`, reason: 'evn不一致',
      user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', bcop_openstack_create_time: '2026-11-30 13:38:47',
      ...(assess === undefined ? {} : { 是否清理: assess }),
    })
    // 3 行：复合值是（include+备注） / 否（ignore+备注） / 空（跳过）
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
      mkRow('as-1', '是，需要账号负责人授权'),
      mkRow('as-2', '否，业务已下线'),
      mkRow('as-3', null),
    ]), 'data')
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
    const fileBase64 = buf.toString('base64')

    // viewer 无 editRecord → 403
    const v = await app.inject({ method: 'POST', url: '/api/dirty-data/assess-import', headers: auth(viewerToken), payload: { fileBase64, filename: 'assess.xlsx' } })
    expect(v.statusCode).toBe(403)

    // 先走常规 import 种下 3 行（链式场景同款：一份文件两段；12-10 收紧后主段 admin）
    const seed = await app.inject({ method: 'POST', url: '/api/dirty-data/import', headers: auth(adminToken), payload: { fileBase64, filename: 'assess.xlsx' } })
    expect(seed.statusCode).toBe(200)
    expect(seed.json().inserted).toBe(3)

    // 评估回传（editor 含 editRecord）：是→include（备注拆分） / 否→ignore（status 转 ignored） / 空跳过
    const r1 = await app.inject({ method: 'POST', url: '/api/dirty-data/assess-import', headers: auth(editorToken), payload: { fileBase64, filename: 'assess.xlsx' } })
    expect(r1.statusCode).toBe(200)
    expect(r1.json()).toMatchObject({ updated: 2, skipped: 0, rejected: 0, unmatched: 0, empty: 1, total: 3 })

    const db = getDb()
    const inc = /** @type {any} */ (db.prepare("SELECT assess_decision, assess_note, status FROM competitor_dirty_records WHERE resid='as-1'").get())
    expect(inc.assess_decision).toBe('include')
    expect(inc.assess_note).toBe('需要账号负责人授权')
    expect(inc.status).toBe('pending')
    const ign = /** @type {any} */ (db.prepare("SELECT assess_decision, assess_note, status FROM competitor_dirty_records WHERE resid='as-2'").get())
    expect(ign.assess_decision).toBe('ignore')
    expect(ign.assess_note).toBe('业务已下线')
    expect(ign.status).toBe('ignored')

    // 防改判：重复回传 → 已评估 2 行全 skipped
    const r2 = await app.inject({ method: 'POST', url: '/api/dirty-data/assess-import', headers: auth(editorToken), payload: { fileBase64, filename: 'assess.xlsx' } })
    expect(r2.json()).toMatchObject({ updated: 0, skipped: 2, empty: 1 })

    // 结果层值拒收：已清理/无法清理 → rejected（结果须页面人工反馈）
    const wb2 = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb2, XLSX.utils.json_to_sheet([
      { ...mkRow('as-1'), 是否清理: '已清理' },
    ]), 'data')
    const r3 = await app.inject({ method: 'POST', url: '/api/dirty-data/assess-import', headers: auth(editorToken), payload: { fileBase64: XLSX.write(wb2, { type: 'buffer', bookType: 'xlsx' }).toString('base64'), filename: 'result.xlsx' } })
    expect(r3.json()).toMatchObject({ rejected: 1, updated: 0 })
  })

  it('⑪ 导出（12-10 拍板 a）+ 状态列回导闭环：97 列序 + 产品过滤 + 五态映射 + 终态保护', async () => {
    repo.saveDirtyWatchedAccounts({ high: ['csb_zhuanxiang_test_yuyun2'], medium: [], low: [] })
    const XLSX = await import('xlsx')
    const { EXPORT_DIRTY_COLUMNS, DIRTY_RAW_COLUMN_ORDER } = await import('../dirtyDataRepository.js')

    // ---- Part 1：导出 ----
    // 无 token → 401
    const noauth = await app.inject({ method: 'GET', url: '/api/dirty-data/export' })
    expect(noauth.statusCode).toBe(401)
    // viewer（view 权限）→ 200：能看就能导
    const v = await app.inject({ method: 'GET', url: '/api/dirty-data/export', headers: auth(viewerToken) })
    expect(v.statusCode).toBe(200)
    expect(v.headers['content-type']).toContain('spreadsheetml')
    // 文件名：Content-Disposition 含本地日期与产品名
    const disp = String(v.headers['content-disposition'] || '')
    expect(disp).toContain('UTF-8')
    // 解析导出文件：首行 97 列、前 2 列 = 优先级/状态
    const wbOut = XLSX.read(v.rawPayload, { type: 'buffer' })
    const outRows = XLSX.utils.sheet_to_json(wbOut.Sheets[wbOut.SheetNames[0]], { header: 1, defval: null, raw: false })
    expect(outRows[0].length).toBe(97)
    expect(outRows[0][0]).toBe('优先级')
    expect(outRows[0][1]).toBe('状态')
    // 95 原序列与权威列序逐列对齐（往返键字段 pool_id/resid/resname/type 都在）
    expect(outRows[0].slice(2)).toEqual(DIRTY_RAW_COLUMN_ORDER)
    void EXPORT_DIRTY_COLUMNS
    // ⑨/用例种下的行都在（状态列值 = 页面同源同词）
    const statusColIdx = 1
    const residIdx = outRows[0].indexOf('resid')
    const resids = outRows.slice(1).map((r) => String(r[residIdx]))
    expect(resids).toContain('as-1')
    expect(resids).toContain('as-2')
    const rowAs2 = outRows.slice(1).find((r) => String(r[residIdx]) === 'as-2')
    expect(rowAs2[statusColIdx]).toBe('不予清理') // ⑨ 里 as-2 已 ignore → ignored

    // ---- Part 2：状态列回导闭环 ----
    // 用例⑨后库态：as-1=include/pending（待清理）、as-2=ignored（终态）、as-3=未评估
    // 线下改状态：as-1 待清理→已清理（结果类，待清理行可收）；as-3 待评估→待清理（评估类）
    const wbBack = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wbBack, XLSX.utils.json_to_sheet([
      { pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid: 'as-1', resname: 'Subnet_as-1', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', 状态: '已清理' },
      { pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid: 'as-3', resname: 'Subnet_as-3', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', 状态: '待清理' },
      { pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid: 'as-2', resname: 'Subnet_as-2', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', 状态: '待清理' }, // 终态行 → 跳过
    ]), 'data')
    const backB64 = XLSX.write(wbBack, { type: 'buffer', bookType: 'xlsx' }).toString('base64')
    const rBack = await app.inject({ method: 'POST', url: '/api/dirty-data/assess-import', headers: auth(editorToken), payload: { fileBase64: backB64, filename: 'roundtrip.xlsx' } })
    expect(rBack.statusCode).toBe(200)
    // as-1 已清理（updated）、as-3 待清理（updated）、as-2 终态跳过
    expect(rBack.json()).toMatchObject({ updated: 2, skipped: 1 })

    const db = getDb()
    const s1 = /** @type {any} */ (db.prepare("SELECT status, assess_decision FROM competitor_dirty_records WHERE resid='as-1'").get())
    expect(s1.status).toBe('cleaned')
    expect(s1.assess_decision).toBe('include')
    const s3 = /** @type {any} */ (db.prepare("SELECT status, assess_decision FROM competitor_dirty_records WHERE resid='as-3'").get())
    expect(s3.status).toBe('pending')
    expect(s3.assess_decision).toBe('include')
    const s2 = /** @type {any} */ (db.prepare("SELECT status FROM competitor_dirty_records WHERE resid='as-2'").get())
    expect(s2.status).toBe('ignored') // 终态未被翻案

    // ---- Part 3：防改判（待清理行收评估类 → 跳过）----
    const wbAgain = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wbAgain, XLSX.utils.json_to_sheet([
      { pool_id: 'CIDC-RP-45', group: '2', type: '网络', main_type: '网络', resid: 'as-3', resname: 'Subnet_as-3', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', 状态: '不予清理' },
    ]), 'data')
    const rAgain = await app.inject({ method: 'POST', url: '/api/dirty-data/assess-import', headers: auth(editorToken), payload: { fileBase64: XLSX.write(wbAgain, { type: 'buffer', bookType: 'xlsx' }).toString('base64'), filename: 'flip.xlsx' } })
    expect(rAgain.json()).toMatchObject({ updated: 0, skipped: 1 })
    const s3b = /** @type {any} */ (db.prepare("SELECT status, assess_decision FROM competitor_dirty_records WHERE resid='as-3'").get())
    expect(s3b.assess_decision).toBe('include') // 未被改判

    // ---- Part 4：产品过滤导出 ----
    const vX = await app.inject({ method: 'GET', url: '/api/dirty-data/export?product=不存在的产品', headers: auth(viewerToken) })
    expect(vX.statusCode).toBe(200)
    const wbX = XLSX.read(vX.rawPayload, { type: 'buffer' })
    const xRows = XLSX.utils.sheet_to_json(wbX.Sheets[wbX.SheetNames[0]], { header: 1, defval: null, raw: false })
    expect(xRows.length).toBe(1) // 仅表头，无数据行
    // 审计
    const audit = /** @type {any} */ (db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='competitor_dirty.export'").get())
    expect(audit.c).toBeGreaterThanOrEqual(2)
  })

  it('⑩ admin 一键清空（12-09）：清表 + ingestion state 重置；editor/viewer 403', async () => {
    const db = getDb()
    const before = /** @type {any} */ (db.prepare('SELECT COUNT(*) c FROM competitor_dirty_records').get()).c
    expect(before).toBeGreaterThan(0)
    // state 先写成「今天已拉」形态，验证清空会重置（防重启 catchUp 跳过补拉）
    db.prepare("UPDATE meta SET value = json_set(value, '$.lastFetchDate', '2099-01-01') WHERE key = 'competitor_dirty_email_ingestion_state_v1'").run()

    // editor 无 admin → 403
    const e = await app.inject({ method: 'POST', url: '/api/dirty-data/clear-all', headers: auth(editorToken) })
    expect(e.statusCode).toBe(403)
    // viewer → 403
    const v = await app.inject({ method: 'POST', url: '/api/dirty-data/clear-all', headers: auth(viewerToken) })
    expect(v.statusCode).toBe(403)

    // admin → 清空
    const ok = await app.inject({ method: 'POST', url: '/api/dirty-data/clear-all', headers: auth(adminToken) })
    expect(ok.statusCode).toBe(200)
    const body = ok.json()
    expect(body.deleted).toBe(before)
    // 表已空 + state 已重置（lastFetchDate 为空 → 重启 catchUp 不误判）
    const after = /** @type {any} */ (db.prepare('SELECT COUNT(*) c FROM competitor_dirty_records').get()).c
    expect(after).toBe(0)
    const state = /** @type {any} */ (db.prepare("SELECT value FROM meta WHERE key = 'competitor_dirty_email_ingestion_state_v1'").get())
    expect(JSON.parse(state.value).lastFetchDate).toBe('')
    // 审计
    const audit = /** @type {any} */ (db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='competitor_dirty.clear_all'").get())
    expect(audit.c).toBe(1)
  })

  it('⑰ type-product-map（12-17）：默认形态不变 / withUnmapped 只列清单内未映射类型 / 未选产品与枚举外产品 400 且不落库 / 多对一可保存', async () => {
    // 自带数据与映射表恢复——不依赖前面用例（上一条用例已清空整表），也不污染映射表
    const originalMap = repo.readDirtyTypeProductMap()
    repo.saveDirtyWatchedAccounts({ high: ['map_in'], medium: [], low: [] })
    repo.insertDirtyRecords([
      makeInput({ resid: 'map-u1', userName: 'map_in', mainType: 'new_type_in' }),
      makeInput({ resid: 'map-u2', userName: 'map_in', mainType: 'new_type_in' }),
      makeInput({ resid: 'map-u3', userName: 'map_out', mainType: 'new_type_out' }),
    ], { filterByWatched: false })
    try {
      // ① 默认形态：{ 类型: 产品 }，不带包裹结构（向后兼容——形态变化会波及全部读方）
      const plain = await app.inject({ method: 'GET', url: '/api/dirty-data/type-product-map', headers: auth(viewerToken) })
      expect(plain.statusCode).toBe(200)
      expect(plain.json()).toEqual(originalMap)
      expect(plain.json()).not.toHaveProperty('map')

      // ② withUnmapped：只列清单内账号的类型（map_out 不在关注账号清单内，不应出现）
      const wrapped = await app.inject({ method: 'GET', url: '/api/dirty-data/type-product-map?withUnmapped=1', headers: auth(viewerToken) })
      expect(wrapped.statusCode).toBe(200)
      const body = wrapped.json()
      expect(body.map).toEqual(originalMap)
      expect(body.unmappedTypes).toEqual([{ type: 'new_type_in', count: 2 }])

      // ③ 空产品名 → 400
      const empty = await app.inject({
        method: 'POST', url: '/api/dirty-data/type-product-map', headers: auth(editorToken),
        payload: { 网络: '虚拟私有云', new_type_in: '   ' },
      })
      expect(empty.statusCode).toBe(400)
      expect(empty.json().error).toContain('new_type_in')

      // ④ 产品不在固定三项内 → 400（12-17 拍板：归入产品单选，下拉固定三项，不接受自由输入）。
      //    大小写变体同样算枚举外——不再有「近似重名查重」这套逻辑，统一按枚举拦。
      const outside = await app.inject({
        method: 'POST', url: '/api/dirty-data/type-product-map', headers: auth(editorToken),
        payload: { 网络: '虚拟私有云', new_type_in: '弹性公网ip', 专线: '自建产品' },
      })
      expect(outside.statusCode).toBe(400)
      expect(outside.json().error).toContain('弹性公网ip')
      expect(outside.json().error).toContain('自建产品')
      expect(outside.json().error).toContain('可选')

      // ③④ 均未落库：读回仍等于原映射表
      expect(repo.readDirtyTypeProductMap()).toEqual(originalMap)

      // ⑤ 多对一是正常形态（12-17 线上实证：默认映射 7 类型 → 虚拟私有云曾被误判「产品名重复」整表拒存）：
      //    多个资源类型映射到同一产品 → 200，且逐项落库
      const manyToOne = await app.inject({
        method: 'POST', url: '/api/dirty-data/type-product-map', headers: auth(editorToken),
        payload: { 安全组: '虚拟私有云', 网络: '虚拟私有云', port: '虚拟私有云', 共享带宽: '弹性公网IP', fip_dummy: '弹性公网IP', 专线: '云组网' },
      })
      expect(manyToOne.statusCode).toBe(200)
      for (const [k, v] of Object.entries({ 安全组: '虚拟私有云', 网络: '虚拟私有云', port: '虚拟私有云', 共享带宽: '弹性公网IP', fip_dummy: '弹性公网IP', 专线: '云组网' })) {
        expect(manyToOne.json()[k]).toBe(v)
      }
    } finally {
      repo.saveDirtyTypeProductMap(originalMap)
      repo.saveDirtyWatchedAccounts({ high: ['route_h', 'csb_zhuanxiang_test_yuyun2'], medium: [], low: ['route_x'] })
    }
  })

  it('⑱ 确认已清理（12-17 拍板 D2）：editRecord 可清复现标签且状态不变；无标签 409；viewer 403；审计落库；?recurring=1 筛选', async () => {
    // 读视图关注账号过滤：route_x 必须在清单内（finally 已恢复，此处显式保证）
    repo.saveDirtyWatchedAccounts({ high: ['route_h'], medium: [], low: ['route_x'] })
    const id = await seedOne('rc-route-1')
    // 走到已清理
    const assess = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/assess`, headers: auth(editorToken), payload: { decision: 'include', note: '' } })
    expect(assess.statusCode).toBe(200)
    const result = await app.inject({ method: 'PATCH', url: `/api/dirty-data/records/${id}/status`, headers: auth(editorToken), payload: { status: 'cleaned', note: '已完成清理' } })
    expect(result.statusCode).toBe(200)
    // 再次出现 → 复现
    const re = repo.insertDirtyRecords([makeInput({ resid: 'rc-route-1' })], { filterByWatched: false })
    expect(re.recurring).toBe(1)

    // 深链筛选：status=cleaned&recurring=1 → 命中该行；不带 recurring → 不过滤复现
    const deep = await app.inject({ method: 'GET', url: '/api/dirty-data/records?status=cleaned&recurring=1&pageSize=200', headers: auth(adminToken) })
    expect(deep.statusCode).toBe(200)
    expect(deep.json().items.some((x) => x.id === id)).toBe(true)
    expect(deep.json().items.every((x) => x.recurring === 1)).toBe(true)

    // viewer 无 editRecord → 403
    const denied = await app.inject({ method: 'POST', url: `/api/dirty-data/records/${id}/confirm-cleaned`, headers: auth(viewerToken), payload: {} })
    expect(denied.statusCode).toBe(403)
    expect(repo.getDirtyRecord(id).recurring).toBe(1) // 未被改动

    // editor → 清除成功，状态仍 cleaned，记确认人
    const ok = await app.inject({ method: 'POST', url: `/api/dirty-data/records/${id}/confirm-cleaned`, headers: auth(editorToken), payload: {} })
    expect(ok.statusCode).toBe(200)
    const after = repo.getDirtyRecord(id)
    expect(after.recurring).toBe(0)
    expect(after.status).toBe('cleaned')
    expect(after.status_updated_by).toBe('t_editor') // 原处理痕迹不动
    expect(after.recurring_confirmed_by).toBe('t_editor')

    // 再确认一次 → 409（标签已清）
    const again = await app.inject({ method: 'POST', url: `/api/dirty-data/records/${id}/confirm-cleaned`, headers: auth(editorToken), payload: {} })
    expect(again.statusCode).toBe(409)
    // 不存在 → 404
    const none = await app.inject({ method: 'POST', url: '/api/dirty-data/records/999999/confirm-cleaned', headers: auth(editorToken), payload: {} })
    expect(none.statusCode).toBe(404)

    // 审计落库
    const db = getDb()
    const audit = db.prepare("SELECT detail_json d FROM audit_log WHERE action='competitor_dirty.record_confirm_cleaned' ORDER BY rowid DESC LIMIT 1").get()
    expect(audit).toBeTruthy()
    expect(JSON.parse(audit.d).id).toBe(id)
  })
})
