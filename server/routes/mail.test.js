import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { FASTIFY_SCHEMA_OPTIONS } from '../schemas/common.js'
import { setMailTransportFactory, resetMailTransportFactory } from '../mail/smtp.js'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-mail-api-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-mail-api-xx'
process.env.CORS_ORIGINS = 'http://127.0.0.1:5175'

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

/** @type {import('fastify').FastifyInstance} */
let app
/** @type {Record<string, string>} */
let tokens = {}
/** @type {object[]} */
let sent = []

function authHeader(role) {
  return { authorization: `Bearer ${tokens[role]}` }
}

const describeApi = sqliteAvailable ? describe : describe.skip

describeApi('mail API', () => {
  beforeAll(async () => {
    const { closeDb, getDb } = await import('../db.js')
    closeDb()
    getDb()

    const { createUser } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const admin = await createUser({
      username: 'mail_admin',
      password: 'AdminPass12345!',
      team: '产品运营组',
      role: 'admin',
    })
    const editor = await createUser({
      username: 'mail_editor',
      password: 'EditorPass12345!',
      team: '产品运营组',
      role: 'editor',
    })
    const viewer = await createUser({
      username: 'mail_viewer',
      password: 'ViewerPass12345!',
      team: '产品运营组',
      role: 'viewer',
    })
    tokens = {
      admin: signAccessToken(admin),
      editor: signAccessToken(editor),
      viewer: signAccessToken(viewer),
    }

    const { registerAuthHooks } = await import('../middleware.js')
    const { registerMailRoutes } = await import('./mail.js')
    const { registerSchemaErrorHandler } = await import('../registerSchemaErrorHandler.js')
    app = Fastify({ ...FASTIFY_SCHEMA_OPTIONS })
    registerSchemaErrorHandler(app)
    registerAuthHooks(app)
    registerMailRoutes(app)
    await app.ready()
  })

  afterAll(async () => {
    resetMailTransportFactory()
    await app?.close()
    const { closeDb } = await import('../db.js')
    closeDb()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  beforeEach(async () => {
    sent = []
    setMailTransportFactory(() => ({
      sendMail: async (payload) => {
        sent.push(payload)
        return { messageId: 'test-message' }
      },
    }))
    const { getDb } = await import('../db.js')
    const db = getDb()
    db.exec('DELETE FROM mail_channels')
    db.exec('DELETE FROM mail_recipient_groups')
    db.exec('DELETE FROM mail_templates')
    db.exec("DELETE FROM meta WHERE key = 'mail_public_app_url'")
  })

  it('lists preset templates and omits channel passwords', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/mail/channels',
      headers: authHeader('admin'),
      payload: {
        name: '用后即评',
        dataSourceType: 'post_use_rating',
        host: 'smtp.example.com',
        fromAddress: 'from@example.com',
        password: 'secret-pass',
      },
    })
    expect(create.statusCode).toBe(201)
    expect(create.json().item.password).toBeUndefined()

    const status = await app.inject({
      method: 'GET',
      url: '/api/mail/status',
      headers: authHeader('editor'),
    })
    expect(status.statusCode).toBe(200)
    const body = status.json()
    expect(body.templates.map((item) => item.id)).toEqual(
      expect.arrayContaining(['post_use_report', 'callback_visit_list']),
    )
    expect(body.channels[0]).not.toHaveProperty('password')
    expect(body.channels[0].hasPassword).toBe(true)
    expect(body.groups[0]?.dataSourceType).toBeUndefined()
  })

  it('creates and updates recipient groups with optional cc', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/mail/groups',
      headers: authHeader('admin'),
      payload: {
        name: '产品组',
        emails: ['to@example.com'],
        cc: ['copy@example.com'],
      },
    })
    expect(created.statusCode).toBe(201)
    expect(created.json().item).toMatchObject({
      name: '产品组',
      emails: ['to@example.com'],
      cc: ['copy@example.com'],
    })

    const updated = await app.inject({
      method: 'PATCH',
      url: `/api/mail/groups/${created.json().item.id}`,
      headers: authHeader('admin'),
      payload: { name: '产品组', emails: ['to@example.com'], cc: [] },
    })
    expect(updated.statusCode).toBe(200)
    expect(updated.json().item.cc).toEqual([])
  })

  it('refuses to delete a preset template and replaces placeholders on send', async () => {
    const del = await app.inject({
      method: 'DELETE',
      url: '/api/mail/templates/post_use_report',
      headers: authHeader('admin'),
    })
    expect(del.statusCode).toBe(400)

    await app.inject({
      method: 'PUT',
      url: '/api/mail/public-url',
      headers: authHeader('admin'),
      payload: { publicAppUrl: 'https://insights.example.com' },
    })
    await app.inject({
      method: 'POST',
      url: '/api/mail/channels',
      headers: authHeader('admin'),
      payload: {
        name: '用后即评',
        dataSourceType: 'post_use_rating',
        host: 'smtp.postuse.example',
        fromAddress: 'postuse@example.com',
        password: 'post-secret',
      },
    })
    await app.inject({
      method: 'POST',
      url: '/api/mail/channels',
      headers: authHeader('admin'),
      payload: {
        name: '投诉',
        dataSourceType: 'complaint_ticket',
        host: 'smtp.complaint.example',
        fromAddress: 'complaint@example.com',
        password: 'complaint-secret',
      },
    })
    const custom = await app.inject({
      method: 'POST',
      url: '/api/mail/templates',
      headers: authHeader('admin'),
      payload: {
        name: '自定义',
        subject: '自定义 {周期键}',
        body: '{周期标签} {月报|季报} {绝对链接}',
      },
    })
    expect(custom.statusCode).toBe(201)
    const templateId = custom.json().item.id

    const send = await app.inject({
      method: 'POST',
      url: '/api/mail/send',
      headers: authHeader('editor'),
      payload: {
        templateId,
        dataSourceType: 'post_use_rating',
        periodLabel: '2026年6月',
        reportKey: '2026-06',
        reportKind: 'month',
        linkKind: 'report',
        to: ['ops@example.com'],
        attachment: {
          filename: '用后即评月报-2026-06.html',
          mime: 'text/html;charset=utf-8',
          contentBase64: Buffer.from('<html>report</html>').toString('base64'),
        },
      },
    })
    expect(send.statusCode).toBe(200)
    expect(sent).toHaveLength(1)
    expect(sent[0].from).toBe('postuse@example.com')
    expect(sent[0].subject).toBe('自定义 2026-06')
    expect(sent[0].text).toContain('2026年6月 月报 https://insights.example.com/workbench/post-use-report-v2/2026-06')
    expect(sent[0].attachments[0].filename).toBe('用后即评月报-2026-06.html')

    const sendV2 = await app.inject({
      method: 'POST',
      url: '/api/mail/send',
      headers: authHeader('editor'),
      payload: {
        templateId,
        dataSourceType: 'post_use_rating',
        periodLabel: '2026年10月',
        reportKey: '2026-10',
        reportKind: 'month',
        reportVersion: 'v2',
        linkKind: 'report',
        to: ['ops@example.com'],
        attachment: {
          filename: '用后即评月报-新版-2026-10.html',
          mime: 'text/html;charset=utf-8',
          contentBase64: Buffer.from('<html>report v2</html>').toString('base64'),
        },
      },
    })
    expect(sendV2.statusCode).toBe(200)
    expect(sent[1].text).toContain('https://insights.example.com/workbench/post-use-report-v2/2026-10')
  })

  it('2026-11-24 原子标记：发送成功同请求写"已纳入"（marked 返回）；不传 dispatchItems 维持旧语义', async () => {
    const { postUseVisitDispatchRepository } = await import('../postUseVisitDispatchRepository.js')

    await app.inject({
      method: 'PUT',
      url: '/api/mail/public-url',
      headers: authHeader('admin'),
      payload: { publicAppUrl: 'https://insights.example.com' },
    })
    await app.inject({
      method: 'POST',
      url: '/api/mail/channels',
      headers: authHeader('admin'),
      payload: {
        name: '用后即评原子标记',
        dataSourceType: 'post_use_rating',
        host: 'smtp.atomic.example',
        fromAddress: 'atomic@example.com',
        password: 'atomic-secret',
      },
    })

    const send = await app.inject({
      method: 'POST',
      url: '/api/mail/send',
      headers: authHeader('editor'),
      payload: {
        templateId: 'callback_visit_list',
        dataSourceType: 'post_use_rating',
        periodLabel: '2026年10月',
        linkKind: 'workbench',
        to: ['visit-team@example.com'],
        attachment: {
          filename: '待省代表回访表-2026-10.xlsx',
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          contentBase64: Buffer.from('xlsx').toString('base64'),
        },
        dispatchItems: [
          { itemKey: 'q:C1:弹性公网IP:2026-10', sourceType: 'questionnaire', customerName: '甲', productName: '弹性公网IP', importMonth: '2026-10' },
          { itemKey: 'c:T-001', sourceType: 'callback_non_ten', customerName: '乙', productName: '云监控', importMonth: '2026-10' },
        ],
      },
    })
    expect(send.statusCode).toBe(200)
    expect(send.json().marked).toBe(2)

    // 服务端写入可被既有标记接口读到（幂等消费方闭环）；via=mail
    const items = postUseVisitDispatchRepository.list()
    const keys = items.map((item) => item.itemKey)
    expect(keys).toContain('q:C1:弹性公网IP:2026-10')
    expect(keys).toContain('c:T-001')
    expect(items.every((item) => item.dispatchedVia === 'mail')).toBe(true)

    // 不传 dispatchItems（旧调用方）：不写标记，返回无 marked 字段
    const sendLegacy = await app.inject({
      method: 'POST',
      url: '/api/mail/send',
      headers: authHeader('editor'),
      payload: {
        templateId: 'callback_visit_list',
        dataSourceType: 'post_use_rating',
        periodLabel: '2026年10月',
        linkKind: 'workbench',
        to: ['visit-team@example.com'],
        attachment: {
          filename: '待省代表回访表-legacy.xlsx',
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          contentBase64: Buffer.from('xlsx').toString('base64'),
        },
      },
    })
    expect(sendLegacy.statusCode).toBe(200)
    expect(sendLegacy.json().marked).toBeUndefined()
    expect(postUseVisitDispatchRepository.list()).toHaveLength(2)
  })

  it('2026-12-18 D9：dispatchItems 带 sourceRecordIds 被接受并写入标记 payload；不带该字段的旧形态照常通过', async () => {
    const { postUseVisitDispatchRepository } = await import('../postUseVisitDispatchRepository.js')
    // beforeEach 会清空发信通道与公网地址：本用例自备前提（不依赖其他用例留下的状态）
    await app.inject({
      method: 'PUT',
      url: '/api/mail/public-url',
      headers: authHeader('admin'),
      payload: { publicAppUrl: 'https://insights.example.com' },
    })
    await app.inject({
      method: 'POST',
      url: '/api/mail/channels',
      headers: authHeader('admin'),
      payload: {
        name: '用后即评来源记录标记',
        dataSourceType: 'post_use_rating',
        host: 'smtp.d9.example',
        fromAddress: 'd9@example.com',
        password: 'd9-secret',
      },
    })
    const sendWith = (dispatchItems) =>
      app.inject({
        method: 'POST',
        url: '/api/mail/send',
        headers: authHeader('editor'),
        payload: {
          templateId: 'callback_visit_list',
          dataSourceType: 'post_use_rating',
          periodLabel: '2026年10月',
          linkKind: 'workbench',
          to: ['visit-team@example.com'],
          attachment: {
            filename: '待省代表回访表-d9.xlsx',
            mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml-sheet',
            contentBase64: Buffer.from('xlsx').toString('base64'),
          },
          dispatchItems,
        },
      })

    // schema 是 additionalProperties: false——漏声明该字段会让整个请求被 400 拒绝
    const send = await sendWith([
      {
        itemKey: 'q:D9MAIL:弹性公网IP:2026-10',
        sourceType: 'questionnaire',
        customerName: '丁',
        productName: '弹性公网IP',
        importMonth: '2026-10',
        sourceRecordIds: ['r-mail-1', 'r-mail-2'],
      },
      { itemKey: 'c:D9-LEGACY', sourceType: 'callback_non_ten', customerName: '戊', productName: '云监控', importMonth: '2026-10' },
    ])
    expect(send.statusCode).toBe(200)
    expect(send.json().marked).toBe(2)

    const items = postUseVisitDispatchRepository.list()
    expect(items.find((item) => item.itemKey === 'q:D9MAIL:弹性公网IP:2026-10')?.sourceRecordIds).toEqual(['r-mail-1', 'r-mail-2'])
    // 旧形态（不带该字段）：payload 里归一为 []，不影响标记成功
    expect(items.find((item) => item.itemKey === 'c:D9-LEGACY')?.sourceRecordIds).toEqual([])
  })

  it('keeps the report attachment when sending with the callback template', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/mail/public-url',
      headers: authHeader('admin'),
      payload: { publicAppUrl: 'https://insights.example.com' },
    })
    await app.inject({
      method: 'POST',
      url: '/api/mail/channels',
      headers: authHeader('admin'),
      payload: {
        name: '用后即评',
        dataSourceType: 'post_use_rating',
        host: 'smtp.example.com',
        fromAddress: 'from@example.com',
        // 2026-11-09 新口径：新建通道授权码必填（本用例聚焦附件保留，非通道校验）
        password: 'secret-pass',
      },
    })
    const send = await app.inject({
      method: 'POST',
      url: '/api/mail/send',
      headers: authHeader('editor'),
      payload: {
        templateId: 'callback_visit_list',
        dataSourceType: 'post_use_rating',
        periodLabel: '2026年6月',
        reportKey: '2026-06',
        reportKind: 'month',
        linkKind: 'report',
        to: ['ops@example.com'],
        attachment: {
          filename: '用后即评月报-2026-06.html',
          mime: 'text/html;charset=utf-8',
          contentBase64: Buffer.from('<html>still-html</html>').toString('base64'),
        },
      },
    })
    expect(send.statusCode).toBe(200)
    expect(sent[0].attachments[0].filename).toMatch(/\.html$/)
    expect(sent[0].text).toContain('/workbench/post-use-report-v2/2026-06')
  })

  it('returns 503 without a public URL or post-use channel, and 403 for viewers', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: '/api/mail/send',
      headers: authHeader('editor'),
      payload: {
        templateId: 'post_use_report',
        dataSourceType: 'post_use_rating',
        linkKind: 'report',
        to: ['ops@example.com'],
        attachment: {
          filename: 'a.html',
          mime: 'text/html',
          contentBase64: Buffer.from('a').toString('base64'),
        },
      },
    })
    expect(missing.statusCode).toBe(503)

    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/mail/channels',
      headers: authHeader('viewer'),
      payload: {
        name: 'x',
        dataSourceType: 'post_use_rating',
        host: 'smtp.example.com',
        fromAddress: 'from@example.com',
      },
    })
    expect(forbidden.statusCode).toBe(403)
  })

  it('returns the SMTP failure reason instead of a generic 发送失败', async () => {
    setMailTransportFactory(() => ({
      sendMail: async () => {
        const err = new Error('Invalid login')
        err.code = 'EAUTH'
        err.response = '535 5.7.8 Error: authentication failed'
        throw err
      },
    }))
    await app.inject({
      method: 'PUT',
      url: '/api/mail/public-url',
      headers: authHeader('admin'),
      payload: { publicAppUrl: 'https://insights.example.com' },
    })
    await app.inject({
      method: 'POST',
      url: '/api/mail/channels',
      headers: authHeader('admin'),
      payload: {
        name: '用后即评',
        dataSourceType: 'post_use_rating',
        host: 'smtp.example.com',
        fromAddress: 'from@example.com',
        password: 'secret',
      },
    })
    const send = await app.inject({
      method: 'POST',
      url: '/api/mail/send',
      headers: authHeader('editor'),
      payload: {
        templateId: 'post_use_report',
        dataSourceType: 'post_use_rating',
        linkKind: 'report',
        reportKey: '2026-06',
        to: ['ops@example.com'],
        attachment: {
          filename: 'a.html',
          mime: 'text/html',
          contentBase64: Buffer.from('a').toString('base64'),
        },
      },
    })
    expect(send.statusCode).toBe(502)
    expect(send.json().error).toBe('SMTP 认证失败：535 5.7.8 Error: authentication failed')
  })
})
