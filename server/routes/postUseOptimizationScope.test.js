import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Fastify from 'fastify'

// 2026-12-21 用户拍板：优化建议批量生成必须限定范围（记录 id 或周期月份），
// 两者皆空不再回退全量。页面入口（反馈库·用后即评满意度两 tab）一律带当前周期月份。
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-post-use-optimization-scope-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-post-use-optimization-scope-xx'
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
let token = ''

const describeScope = sqliteAvailable ? describe : describe.skip

function post(body) {
  return app.inject({
    method: 'POST',
    url: '/api/storage/records/enrich',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: body,
  })
}

describeScope('POST /api/storage/records/enrich · post_use_optimization 必须限定范围', () => {
  // 建库 + 密码哈希 + 路由模块加载在本机实测 4~7s，机器负载高时越过默认 10s 钩子上限会被
  // 整组 skipped 并显示为通过（同目录 postUseJourneyPendingCount.test.js 实测同现象）——显式放宽。
  beforeAll(async () => {
    const { closeDb, getDb } = await import('../db.js')
    closeDb()
    getDb()

    const { createUser } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const editor = await createUser({
      username: 'post_use_optimization_scope_editor',
      password: 'EditorPass12345!',
      team: '产品运营组',
      role: 'editor',
    })
    token = signAccessToken(editor)

    const { registerAuthHooks } = await import('../middleware.js')
    const { registerStorageRoutes } = await import('./storage.js')
    app = Fastify()
    registerAuthHooks(app)
    registerStorageRoutes(app)
    await app.ready()
  }, 60_000)

  afterAll(async () => {
    await app?.close()
    const { closeDb } = await import('../db.js')
    closeDb()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('省代表回访：recordIds 与 dataMonth 皆空 → 400，不回退全量', async () => {
    const res = await post({
      mode: 'post_use_optimization',
      dataSourceType: 'post_use_rating',
      retagOptions: { entityType: 'visit' },
      settings: {},
    })
    expect(res.statusCode).toBe(400)
    expect(JSON.parse(res.body).error).toContain('限定记录或周期范围')
  })

  it('产品部溯源：recordIds 与 dataMonth 皆空 → 400，不回退全量', async () => {
    const res = await post({
      mode: 'post_use_optimization',
      dataSourceType: 'post_use_rating',
      retagOptions: { entityType: 'trace' },
      settings: {},
    })
    expect(res.statusCode).toBe(400)
    expect(JSON.parse(res.body).error).toContain('限定记录或周期范围')
  })

  it('带周期月份 → 通过范围校验（月份无匹配实体时走「无记录」即时返回，不启动后台任务）', async () => {
    for (const entityType of ['visit', 'trace']) {
      const res = await post({
        mode: 'post_use_optimization',
        dataSourceType: 'post_use_rating',
        dataMonth: '2099-01、2099-02',
        retagOptions: { entityType },
        settings: {},
      })
      expect(res.statusCode).not.toBe(400)
      const body = JSON.parse(res.body)
      expect(body.ok).toBe(true)
      expect(body.taskId).toBeUndefined()
    }
  })

  it('带 recordIds → 通过范围校验', async () => {
    const res = await post({
      mode: 'post_use_optimization',
      dataSourceType: 'post_use_rating',
      recordIds: ['not-exist-visit-id'],
      retagOptions: { entityType: 'visit' },
      settings: {},
    })
    expect(res.statusCode).not.toBe(400)
    expect(JSON.parse(res.body).ok).toBe(true)
  })

  it('issue_link_auto 不受影响：无范围仍放行（既有「月过滤缺省跑全量」口径）', async () => {
    const res = await post({
      mode: 'issue_link_auto',
      dataSourceType: 'post_use_rating',
      retagOptions: {},
      settings: {},
    })
    expect(res.statusCode).not.toBe(400)
  })
})
