/**
 * 专题推荐路由守卫测试（12-04 拍板：推荐改服务端月度自动生成）。
 * 覆盖：GET status（view 可读）、POST regenerate 权限（manageTags）、
 * 409 inflight 去重、202 异步接受 + 审计落库。
 * 模式对齐 patrolEmailIngestion.route.test.js：env 先行 + 动态 import +
 * onRequest 注入不绕过 requirePermission（真走中间件）；调度器 mock 掉
 * 生成链（路由测试不重数据链路），inflight 语义靠 Promise 挂起精确控制。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-topic-recommend-route-'))
process.env.AUTH_DATABASE_PATH = path.join(TMP_DIR, 't.db')
process.env.SERVER_DATA_DIR = TMP_DIR
process.env.JWT_SECRET = 'test-jwt-secret-for-topic-recommend-route'

// mock 调度器：状态读快照给确定性值；生成链挂起（控 inflight 翻转时机）
vi.mock('../topicRecommendScheduler.js', () => ({
  generateTopicRecommendations: vi.fn(() => new Promise(() => {})), // 永挂起 → inflight 稳定为 true
  readRecommendScheduleSnapshot: vi.fn(() => ({
    lastRunMonth: '2026-12', lastRunAt: '2026-12-01T00:00:00.000Z', lastResult: 'ok', lastError: '',
  })),
}))

const sqliteMod = await import('../db.js').catch(() => null)
const sqliteAvailable = Boolean(sqliteMod?.getDb)
const { getDb, closeDb } = sqliteAvailable
  ? /** @type {typeof import('../db.js')} */ (sqliteMod)
  : /** @type {any} */ ({})

describe.skipIf(!sqliteAvailable)('topicRecommend 路由守卫', () => {
  /** @type {import('fastify').FastifyInstance | null} */
  let app = null
  let adminToken = ''
  let editorToken = ''
  let viewerToken = ''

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
    const { registerTopicRecommendRoutes, resetTopicRecommendManualInflight } = await import('./topicRecommend.route.js')
    app = Fastify({ logger: false })
    registerAuthHooks(app)
    registerTopicRecommendRoutes(app)
    await app.ready()
    resetTopicRecommendManualInflight()
  })

  afterAll(async () => {
    await app?.close()
    closeDb()
  })

  beforeEach(async () => {
    // 每条测试重置 inflight（mock 生成链永挂起 → inflight 不会自然翻转，防状态泄漏）
    const { resetTopicRecommendManualInflight } = await import('./topicRecommend.route.js')
    resetTopicRecommendManualInflight()
  })

  it('GET status（view）——viewer 可读，含 snapshot + manualInflight', async () => {
    const res = await app?.inject({ method: 'GET', url: '/api/topic-recommend/status', headers: { authorization: `Bearer ${viewerToken}` } })
    expect(res?.statusCode).toBe(200)
    const body = res?.json()
    expect(body.lastRunMonth).toBe('2026-12')
    expect(body.lastResult).toBe('ok')
    expect(body).toHaveProperty('manualInflight')
  })

  it('POST regenerate（manageTags）——admin 202 + 审计落库', async () => {
    const res = await app?.inject({ method: 'POST', url: '/api/topic-recommend/regenerate', headers: { authorization: `Bearer ${adminToken}` } })
    expect(res?.statusCode).toBe(202)
    expect(res?.json().accepted).toBe(true)
    // 审计
    const db = getDb()
    const audit = db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='topic_recommend.manual_regenerate'").get()
    expect(/** @type {any} */ (audit).c).toBe(1)
  })

  it('POST regenerate 二连发——第二发 409（inflight 去重；mock 生成链永挂起保证确定性）', async () => {
    const res1 = await app?.inject({ method: 'POST', url: '/api/topic-recommend/regenerate', headers: { authorization: `Bearer ${adminToken}` } })
    expect(res1?.statusCode).toBe(202)
    const res2 = await app?.inject({ method: 'POST', url: '/api/topic-recommend/regenerate', headers: { authorization: `Bearer ${adminToken}` } })
    expect(res2?.statusCode).toBe(409)
    // status 端点此时应报 manualInflight=true
    const status = await app?.inject({ method: 'GET', url: '/api/topic-recommend/status', headers: { authorization: `Bearer ${viewerToken}` } })
    expect(status?.json().manualInflight).toBe(true)
  })

  it('POST regenerate 权限——editor 有 manageTags → 202；viewer 403', async () => {
    // 权限矩阵真源（src/domain/auth/permissions.js）：editor 含 manageTags，viewer 仅 view/viewAudit/export
    const res1 = await app?.inject({ method: 'POST', url: '/api/topic-recommend/regenerate', headers: { authorization: `Bearer ${editorToken}` } })
    expect(res1?.statusCode).toBe(202)
    const res2 = await app?.inject({ method: 'POST', url: '/api/topic-recommend/regenerate', headers: { authorization: `Bearer ${viewerToken}` } })
    expect(res2?.statusCode).toBe(403)
  })

  it('未认证 401', async () => {
    const res = await app?.inject({ method: 'POST', url: '/api/topic-recommend/regenerate' })
    expect(res?.statusCode).toBe(401)
  })
})
