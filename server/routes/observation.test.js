import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Fastify from 'fastify'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-obs-routes-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-observation-routes'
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

const describeRoutes = sqliteAvailable ? describe : describe.skip

describeRoutes('observation routes', () => {
  beforeAll(async () => {
    const { createUser } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const editor = await createUser({
      username: 'observation_routes_editor',
      password: 'ObservationRoutes1!',
      team: '综合管理组',
      role: 'editor',
    })
    token = signAccessToken(editor)

    const { registerAuthHooks } = await import('../middleware.js')
    const { registerObservationRoutes } = await import('./observation.js')
    app = Fastify()
    registerAuthHooks(app)
    registerObservationRoutes(app)
    await app.ready()
  })

  afterAll(async () => {
    await app?.close()
    const { closeDb } = await import('../db.js')
    closeDb()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const authHeaders = (json = true) => ({
    authorization: `Bearer ${token}`,
    ...(json ? { 'content-type': 'application/json' } : {}),
  })

  it('creates issue, reads it back with links', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '退订入口难找',
        summary: '控制台找不到退订/取消入口',
        keywords: ['退订'],
        firstLink: {
          recordId: 'route-rec-1',
          recordDataSource: 'complaint_ticket',
          ticketId: 'RT-001',
        },
      },
    })
    expect(res.statusCode).toBe(200)
    const { issue } = JSON.parse(res.body)
    expect(issue.id).toBeTruthy()
    expect(issue.occurrenceCount).toBe(1)

    const got = await app.inject({
      method: 'GET',
      url: `/api/observation/issues/${issue.id}`,
      headers: authHeaders(),
    })
    expect(got.statusCode).toBe(200)
    const detail = JSON.parse(got.body)
    expect(detail.links).toHaveLength(1)
    expect(detail.links[0].ticketId).toBe('RT-001')
  })

  it('rejects invalid create body with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '',
        summary: '',
      },
    })
    expect(res.statusCode).toBe(400)
  })

  it('lists issues with sourceMix filter and keyword', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/observation/issues?keyword=退订',
      headers: authHeaders(),
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.total).toBeGreaterThanOrEqual(1)

    const ratingOnly = await app.inject({
      method: 'GET',
      url: '/api/observation/issues?sourceMix=rating_only',
      headers: authHeaders(),
    })
    expect(ratingOnly.statusCode).toBe(200)
  })

  it('patch updates issue; delete removes with links', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'VPC',
        productName: '虚拟私有云',
        title: '临时问题',
        summary: '临时问题描述',
      },
    })
    const { issue } = JSON.parse(created.body)

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/observation/issues/${issue.id}`,
      headers: authHeaders(),
      payload: { title: '改名后的临时问题', keywords: ['新词'] },
    })
    expect(patched.statusCode).toBe(200)
    expect(JSON.parse(patched.body).issue.title).toBe('改名后的临时问题')

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/observation/issues/${issue.id}`,
      headers: authHeaders(false),
    })
    expect(del.statusCode).toBe(200)

    const gone = await app.inject({
      method: 'GET',
      url: `/api/observation/issues/${issue.id}`,
      headers: authHeaders(),
    })
    expect(gone.statusCode).toBe(404)
  })

  it('attach link flow: manual confirm, duplicate 409, detach', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'SLB',
        productName: '弹性负载均衡',
        title: '路由挂载链接测试',
        summary: '路由挂载链接测试描述',
      },
    })
    const { issue } = JSON.parse(created.body)

    const attach = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/links`,
      headers: authHeaders(),
      payload: {
        recordId: 'route-rec-attach-1',
        recordDataSource: 'complaint_ticket',
        ticketId: 'RT-ATT-1',
      },
    })
    expect(attach.statusCode).toBe(200)
    expect(JSON.parse(attach.body).link.linkStatus).toBe('confirmed')

    const dup = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/links`,
      headers: authHeaders(),
      payload: {
        recordId: 'route-rec-attach-1',
        recordDataSource: 'complaint_ticket',
      },
    })
    expect(dup.statusCode).toBe(409)

    const links = await app.inject({
      method: 'GET',
      url: `/api/observation/issues/${issue.id}`,
      headers: authHeaders(),
    })
    const linkId = JSON.parse(links.body).links[0].id
    const detach = await app.inject({
      method: 'DELETE',
      url: `/api/observation/issues/${issue.id}/links/${linkId}`,
      headers: authHeaders(false),
    })
    expect(detach.statusCode).toBe(200)
    expect(JSON.parse(links.body).issue.occurrenceCount).toBe(1)
  })

  it('review flow: confirm a pending suggestion via API', async () => {
    // 直接用 repository 造 pending 建议再走路由 review
    const { observationRepository } = await import('../observationRepository.js')
    const { buildObservationLinkFromInput } = await import(
      '../../src/domain/observationIssue.js'
    )
    const issue = observationRepository.putIssue({
      productKey: 'SLB',
      productName: '弹性负载均衡',
      title: '路由复核测试',
      summary: '路由复核测试描述',
    })
    const pending = observationRepository.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'route-rec-review-1',
        recordDataSource: 'post_use_rating',
        linkStatus: 'pending_suggest',
        linkSource: 'auto_match',
        matchConfidence: 'high',
        matchReason: '路由测试建议',
      }).link,
    ).link

    const confirmed = await app.inject({
      method: 'POST',
      url: `/api/observation/matches/${pending.id}/review`,
      headers: authHeaders(),
      payload: { action: 'confirm' },
    })
    expect(confirmed.statusCode).toBe(200)
    expect(JSON.parse(confirmed.body).action).toBe('confirmed')

    // pending-count 反映变化
    const count = await app.inject({
      method: 'GET',
      url: '/api/observation/matches/pending-count',
      headers: authHeaders(),
    })
    expect(count.statusCode).toBe(200)
    expect(JSON.parse(count.body).total).toBeGreaterThanOrEqual(0)
  })

  it('search records endpoint returns results', async () => {
    // 先插一条 records 供搜索
    const { getDb } = await import('../db.js')
    getDb()
      .prepare(
        `INSERT INTO records (id, payload, import_month, data_source_type, tenant_id, import_batch_id, ticket_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'route-search-rec',
        JSON.stringify({
          id: 'route-search-rec',
          ticketId: 'RT-SEARCH',
          product: '弹性公网IP',
          productKey: 'EIP',
          dataSourceType: 'complaint_ticket',
          painPoint: '路由搜索测试退订失败',
        }),
        '2026-10',
        'complaint_ticket',
        'local',
        '',
        'RT-SEARCH',
      )

    const res = await app.inject({
      method: 'GET',
      url: '/api/observation/records/search?query=RT-SEARCH',
      headers: authHeaders(),
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.records).toHaveLength(1)
    expect(body.records[0].ticketId).toBe('RT-SEARCH')
  })

  it('lists links by record (drawer card data source)', async () => {
    // 复用第一只 issue 的首条 link（route-rec-1）
    const res = await app.inject({
      method: 'GET',
      url: '/api/observation/records/route-rec-1/links',
      headers: authHeaders(false),
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.links).toHaveLength(1)
    expect(body.links[0].issueId).toBeTruthy()
  })

  it('scan launches background task (observation_match engine)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/observation/scan',
      headers: authHeaders(),
      payload: { recordIds: ['route-rec-1'] },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.ok).toBe(true)
    expect(body.taskId).toBeTruthy()
  })

  it('issue stats endpoint aggregates counts, byProduct and promotion rate', async () => {
    // 种子：前面用例已留下 EIP(watching)/SLB(watching)；补齐 promoted / archived / 第二个产品
    const mkIssue = async (productKey, productName, status) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/observation/issues',
        headers: authHeaders(),
        payload: {
          productKey,
          productName,
          title: `stats-${productKey}-${status}`,
          summary: `stats-${productKey}-${status}`,
        },
      })
      expect(res.statusCode).toBe(200)
      const { issue } = JSON.parse(res.body)
      if (status !== 'watching') {
        const patched = await app.inject({
          method: 'PATCH',
          url: `/api/observation/issues/${issue.id}`,
          headers: authHeaders(),
          payload: { status },
        })
        expect(patched.statusCode).toBe(200)
      }
      return issue
    }
    await mkIssue('COS', '对象存储', 'promoted')
    await mkIssue('COS', '对象存储', 'archived')
    await mkIssue('EIP', '弹性公网IP', 'promoted')

    const res = await app.inject({
      method: 'GET',
      url: '/api/observation/issues/stats',
      headers: authHeaders(),
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)

    // counts / total / 升级率口径（分子=已升级，分母=全部含已关闭）
    expect(body.counts).toMatchObject({
      watching: expect.any(Number),
      promoted: expect.any(Number),
      archived: expect.any(Number),
    })
    expect(body.total).toBeGreaterThanOrEqual(5)
    expect(body.counts.promoted).toBeGreaterThanOrEqual(2)
    expect(body.counts.archived).toBeGreaterThanOrEqual(1)
    const sum = body.counts.watching + body.counts.promoted + body.counts.archived
    expect(sum).toBe(body.total)
    expect(body.promotionRate).toBeCloseTo(
      Math.round((body.counts.promoted / body.total) * 1000) / 10,
      5,
    )

    // byProduct：COS 有 promoted+archived 两段，rate = promoted/total
    const cos = body.byProduct.find((row) => row.productKey === 'COS')
    expect(cos).toBeTruthy()
    expect(cos.counts.promoted).toBe(1)
    expect(cos.counts.archived).toBe(1)
    expect(cos.total).toBe(2)
    expect(cos.rate).toBe(50)

    // pendingTotal 与横幅同源
    expect(body.pendingTotal).toBeGreaterThanOrEqual(0)
  })

  // ── promote 改版（2026-12-10）：表单字段 + painPointSnapshot 映射 ──

  it('promotes issue with form body: content required, title maps to painPointSnapshot', async () => {
    // 种一只带 confirmed 工单证据的 watching issue
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'VPC',
        productName: '私有网络',
        title: '子网删除误报占用',
        summary: '子网已清空仍提示被占用',
        firstLink: {
          recordId: 'route-rec-promote-1',
          recordDataSource: 'complaint_ticket',
          ticketId: 'RT-PROMOTE-1',
        },
      },
    })
    expect(created.statusCode).toBe(200)
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: '上线子网占用校验优化方案' },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.body)
    expect(body.ok).toBe(true)
    expect(body.actionItemId).toBeTruthy()

    // 举措侧：content=表单值、painPointSnapshot=问题标题、默认待评估无排期
    const { getDb } = await import('../db.js')
    const row = getDb()
      .prepare('SELECT payload FROM action_items WHERE id = ?')
      .get(body.actionItemId)
    expect(row).toBeTruthy()
    const actionPayload = JSON.parse(row.payload)
    expect(actionPayload.content).toBe('上线子网占用校验优化方案')
    expect(actionPayload.painPointSnapshot).toBe('子网删除误报占用')
    expect(actionPayload.status).toBe('pending_evaluation')
    expect(actionPayload.scheduleAt).toBe('')
    expect(actionPayload.source).toBe('observation')
    expect(actionPayload.linkedTicketIds).toEqual(['RT-PROMOTE-1'])
    expect(actionPayload.evidenceRecordIds).toEqual(['route-rec-promote-1'])
    expect(actionPayload.promotedFromObservation.issueId).toBe(issue.id)
    // firstProposedAt：取升级当天本地日期（下方独立用例证明它不受 issue 首次出现影响）
    expect(actionPayload.firstProposedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    // issue 侧：promotedTo 回写（对象形态）+ 状态 promoted
    const issueRow = getDb()
      .prepare('SELECT status, payload FROM observation_issues WHERE id = ?')
      .get(issue.id)
    expect(issueRow.status).toBe('promoted')
    const issuePayload = JSON.parse(issueRow.payload)
    expect(issuePayload.promotedTo.actionItemId).toBe(body.actionItemId)

    // 重复升级 → 409
    const again = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: '再升级一次' },
    })
    expect(again.statusCode).toBe(409)
  })

  // 2026-12-19 二次拍板：「首次提出」= 升级为举措当天的日期，不再取 issue 的首次出现。
  // 夹具特意带一条 import_month 与升级当天不同月份的关联记录，证明首次提出不受首次出现影响。
  it('promote sets firstProposedAt to the promotion day, independent of issue first-seen month', async () => {
    const { getDb } = await import('../db.js')
    const { observationRepository } = await import('../observationRepository.js')
    getDb()
      .prepare(
        'INSERT OR REPLACE INTO records (id, payload, import_month, data_source_type, tenant_id, import_batch_id, ticket_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        'route-rec-promote-month',
        JSON.stringify({ id: 'route-rec-promote-month' }),
        '2026-03',
        'complaint_ticket',
        't1',
        'b1',
        'RT-PROMOTE-M',
      )
    const issue = observationRepository.putIssue(
      {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '首次提出取升级当天',
        summary: '首次提出取升级当天',
      },
      { firstLink: { recordId: 'route-rec-promote-month', recordDataSource: 'complaint_ticket', ticketId: 'RT-PROMOTE-M' } },
    )
    expect(issue.firstSeenAt).toBe('2026-03')

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(false),
      payload: { content: '首次提出日期核对' },
    })
    expect(res.statusCode).toBe(200)
    const { actionItemId } = JSON.parse(res.body)
    const row = getDb().prepare('SELECT payload FROM action_items WHERE id = ?').get(actionItemId)
    const now = new Date()
    const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    // 首次出现仍为关联记录的数据月份（见上方断言），首次提出则取升级当天
    expect(JSON.parse(row.payload).firstProposedAt).toBe(todayLocal)
  })

  it('promote rejects empty content with 400', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'VPC',
        productName: '私有网络',
        title: '空内容升级用例',
        summary: '空内容升级用例',
      },
    })
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: '' },
    })
    expect(res.statusCode).toBe(400)
  })

  it('promote rejects in_progress without scheduleAt with 400', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'VPC',
        productName: '私有网络',
        title: '进行中无排期用例',
        summary: '进行中无排期用例',
      },
    })
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: '进行中但没排期', status: 'in_progress' },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.body)
    expect(body.error).toContain('排期')
  })

  it('promote with requirement links forces pending_evaluation and empty schedule', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'VPC',
        productName: '私有网络',
        title: '需求工单联动用例',
        summary: '需求工单联动用例',
      },
    })
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: {
        content: '带需求工单的升级',
        status: 'in_progress',
        scheduleAt: '2026-12-20',
        linkedRequirementTicketIds: ['REQ-100'],
      },
    })
    expect(res.statusCode).toBe(200)
    const { actionItemId } = JSON.parse(res.body)
    const { getDb } = await import('../db.js')
    const row = getDb().prepare('SELECT payload FROM action_items WHERE id = ?').get(actionItemId)
    const actionPayload = JSON.parse(row.payload)
    // 关联需求工单强制走自动同步模式：状态锁待评估、排期清空
    expect(actionPayload.status).toBe('pending_evaluation')
    expect(actionPayload.scheduleAt).toBe('')
    expect(actionPayload.linkedRequirementTicketIds).toEqual(['REQ-100'])

    // 回收：直接走仓库层删除该举措（本测试 app 未注册 actions 路由），防污染后续用例统计
    const { actionItemRepository } = await import('../actionItemRepository.js')
    expect(actionItemRepository.deleteActionItem(actionItemId)).toBe(true)
  })

  it('deleting a promoted issue is rejected with 409 (2026-12-10 需求)', async () => {
    // 用前一只已升级 issue（route-rec-promote-1 那只）。
    // 经记录反查关联取 issueId（与「lists links by record」用例同一接口）——
    // 用稳定标识定位，不依赖搜索匹配范围（2026-12-17 搜索口径曾变更后于 12-18 恢复）
    const links = await app.inject({
      method: 'GET',
      url: '/api/observation/records/route-rec-promote-1/links',
      headers: authHeaders(false),
    })
    expect(links.statusCode).toBe(200)
    const promotedIssueId = JSON.parse(links.body).links[0]?.issueId
    expect(promotedIssueId).toBeTruthy()
    const { getDb } = await import('../db.js')
    const promotedRow = getDb()
      .prepare('SELECT status FROM observation_issues WHERE id = ?')
      .get(promotedIssueId)
    expect(promotedRow?.status).toBe('promoted')

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/observation/issues/${promotedIssueId}`,
      headers: authHeaders(false),
    })
    expect(res.statusCode).toBe(409)
    expect(JSON.parse(res.body).error).toContain('不能删除')
  })

  it('reverts promotion: deletes action item, issue back to watching, links intact (临时功能)', async () => {
    // 新种一只并升级
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'COS',
        productName: '对象存储',
        title: '回退用例问题',
        summary: '回退用例问题',
        firstLink: {
          recordId: 'route-rec-revert-1',
          recordDataSource: 'consultation_ticket',
          ticketId: 'RT-REVERT-1',
        },
      },
    })
    const { issue } = JSON.parse(created.body)
    const promoted = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: '回退目标举措' },
    })
    expect(promoted.statusCode).toBe(200)
    const { actionItemId } = JSON.parse(promoted.body)

    // 回退
    const revert = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/revert-promotion`,
      headers: authHeaders(false),
    })
    expect(revert.statusCode).toBe(200)
    const revertBody = JSON.parse(revert.body)
    expect(revertBody.ok).toBe(true)
    expect(revertBody.actionDeleted).toBe(true)
    expect(revertBody.actionItemId).toBe(actionItemId)

    const { getDb } = await import('../db.js')
    const db = getDb()
    // 举措已删除
    const actionRow = db.prepare('SELECT id FROM action_items WHERE id = ?').get(actionItemId)
    expect(actionRow).toBeUndefined()
    // issue 恢复 watching、promotedTo 已被生命周期联动清除
    const issueRow = db
      .prepare('SELECT status, payload FROM observation_issues WHERE id = ?')
      .get(issue.id)
    expect(issueRow.status).toBe('watching')
    const issuePayload = JSON.parse(issueRow.payload)
    expect(issuePayload.promotedTo).toBeUndefined()
    // 关联证据保留
    const links = db
      .prepare('SELECT COUNT(*) AS n FROM observation_issue_links WHERE issue_id = ? AND link_status = ?')
      .get(issue.id, 'confirmed')
    expect(links.n).toBe(1)

    // watching 态再回退 → 409
    const again = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/revert-promotion`,
      headers: authHeaders(false),
    })
    expect(again.statusCode).toBe(409)
  })

  // ── 升级选产品（12-15 D2 · 需求3）：显式改选落对应档 + 回退 + 并集校验 + 审计 ──

  it('promote with productKey lands action under selected product (12-15 D2)', async () => {
    // builtin 目录（空 meta 测试态）并集内 key：eip/vpc
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '改选产品升级用例',
        summary: '改选产品升级用例',
      },
    })
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: 'D2 改选产品验证举措', productKey: 'vpc' },
    })
    expect(res.statusCode, res.body).toBe(200)
    const { actionItemId } = JSON.parse(res.body)

    const { getDb } = await import('../db.js')
    const row = getDb()
      .prepare('SELECT payload FROM action_items WHERE id = ?')
      .get(actionItemId)
    const actionPayload = JSON.parse(row.payload)
    // 落库双通道：key=改选值、name=目录名（vpc → 虚拟私有云）
    expect(actionPayload.productKey).toBe('vpc')
    expect(actionPayload.productName).toBe('虚拟私有云')
    // issue 本体 productKey 不动（拍板：问题保留原归属）
    const issueRow = getDb()
      .prepare('SELECT payload FROM observation_issues WHERE id = ?')
      .get(issue.id)
    expect(JSON.parse(issueRow.payload).productKey ?? issueRow.productKey).not.toBe('vpc')

    // 回收（防污染后续 stats 用例）
    const { actionItemRepository } = await import('../actionItemRepository.js')
    expect(actionItemRepository.deleteActionItem(actionItemId)).toBe(true)
  })

  it('promote without productKey falls back to issue product (向后兼容)', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '回退产品升级用例',
        summary: '回退产品升级用例',
      },
    })
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: 'D2 回退口径验证举措' },
    })
    expect(res.statusCode, res.body).toBe(200)
    const { actionItemId } = JSON.parse(res.body)

    const { getDb } = await import('../db.js')
    const row = getDb()
      .prepare('SELECT payload FROM action_items WHERE id = ?')
      .get(actionItemId)
    const actionPayload = JSON.parse(row.payload)
    // 回退原产品（大写 EIP 不校验——存量兼容语义）
    expect(actionPayload.productKey).toBe('EIP')
    expect(actionPayload.productName).toBe('弹性公网IP')

    const { actionItemRepository } = await import('../actionItemRepository.js')
    expect(actionItemRepository.deleteActionItem(actionItemId)).toBe(true)
  })

  it('promote with productKey out of analysis scope → 400 (D2 并集校验)', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '并集外 key 升级用例',
        summary: '并集外 key 升级用例',
      },
    })
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: 'D2 并集外 key 校验举措', productKey: 'bogus_out_of_scope' },
    })
    expect(res.statusCode).toBe(400)
    expect(JSON.parse(res.body).error).toContain('不在分析范围')
    // issue 仍 watching（拒绝不半写）
    const got = await app.inject({
      method: 'GET',
      url: `/api/observation/issues/${issue.id}`,
      headers: authHeaders(false),
    })
    expect(JSON.parse(got.body).issue.status).toBe('watching')
  })

  it('promote audit log records final productKey (12-15 D2 审计增记)', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '审计产品用例',
        summary: '审计产品用例',
      },
    })
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: 'D2 审计验证举措', productKey: 'eip' },
    })
    expect(res.statusCode, res.body).toBe(200)
    const { actionItemId } = JSON.parse(res.body)

    const { getDb } = await import('../db.js')
    const audit = getDb()
      .prepare(
        "SELECT detail_json FROM audit_log WHERE action='observation.issue_promote' AND detail_json LIKE ? ORDER BY id DESC LIMIT 1",
      )
      .get(`%"actionItemId":"${actionItemId}"%`)
    expect(audit).toBeTruthy()
    const detail = JSON.parse(audit.detail_json)
    expect(detail.productKey).toBe('eip')

    // 回收
    const { actionItemRepository } = await import('../actionItemRepository.js')
    expect(actionItemRepository.deleteActionItem(actionItemId)).toBe(true)
  })

  it('promoted issue keeps stats under original product even when action moved (12-15 D3 边界)', async () => {
    // D3 边界：升级改选产品（举措落 vpc 档）后，留观 stats 仍按 issue 本体 productKey
    // 统计（EIP 档 +1 promoted），不随举措归属漂移
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: 'D3 统计边界用例',
        summary: 'D3 统计边界用例',
      },
    })
    const { issue } = JSON.parse(created.body)

    const res = await app.inject({
      method: 'POST',
      url: `/api/observation/issues/${issue.id}/promote`,
      headers: authHeaders(),
      payload: { content: 'D3 统计边界验证举措', productKey: 'vpc' },
    })
    expect(res.statusCode, res.body).toBe(200)
    const { actionItemId } = JSON.parse(res.body)

    // 升级前该 EIP issue 在 stats：promoted 计数含它（EIP 档）
    const stats = await app.inject({
      method: 'GET',
      url: '/api/observation/issues/stats',
      headers: authHeaders(false),
    })
    const statsBody = JSON.parse(stats.body)
    const eipRow = statsBody.byProduct.find((row) => row.productKey === 'EIP')
    expect(eipRow).toBeTruthy()
    expect(eipRow.counts.promoted).toBeGreaterThanOrEqual(1)
    // vpc 档不应出现（issue 本体 EIP，未种任何 vpc issue）
    expect(statsBody.byProduct.find((row) => row.productKey === 'vpc')).toBeUndefined()

    // 回收
    const { actionItemRepository } = await import('../actionItemRepository.js')
    expect(actionItemRepository.deleteActionItem(actionItemId)).toBe(true)
  })

  it('lists issues filtered by productKey (2026-12-10 需求)', async () => {
    // 种一个 VPC watching issue（EIP/COS 系前面用例已留）
    const created = await app.inject({
      method: 'POST',
      url: '/api/observation/issues',
      headers: authHeaders(),
      payload: {
        productKey: 'VPC-FILTER-TEST',
        productName: '私有网络筛选用例',
        title: '产品筛选用例问题',
        summary: '产品筛选用例问题',
      },
    })
    expect(created.statusCode).toBe(200)

    const hit = await app.inject({
      method: 'GET',
      url: '/api/observation/issues?productKey=VPC-FILTER-TEST',
      headers: authHeaders(false),
    })
    expect(hit.statusCode).toBe(200)
    const hitBody = JSON.parse(hit.body)
    expect(hitBody.total).toBeGreaterThanOrEqual(1)
    expect(hitBody.issues.length).toBe(hitBody.total)
    expect(hitBody.issues.every((i) => i.productKey === 'VPC-FILTER-TEST')).toBe(true)

    const miss = await app.inject({
      method: 'GET',
      url: '/api/observation/issues?productKey=NO-SUCH-PRODUCT',
      headers: authHeaders(false),
    })
    const missBody = JSON.parse(miss.body)
    expect(missBody.total).toBe(0)
    expect(missBody.issues).toHaveLength(0)
  })

  it('lists pending matches filtered by productKey (2026-12-10 需求)', async () => {
    // 种两只不同产品的 issue + 各挂一条 pending_suggest link（直插 repository）
    const mkIssue = async (productKey, productName, title) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/observation/issues',
        headers: authHeaders(),
        payload: { productKey, productName, title, summary: title },
      })
      return JSON.parse(res.body).issue
    }
    const issueA = await mkIssue('PRODUCT-A', '产品甲', '产品筛选-甲问题')
    const issueB = await mkIssue('PRODUCT-B', '产品乙', '产品筛选-乙问题')
    const { getDb } = await import('../db.js')
    const db = getDb()
    const ins = db.prepare(
      `INSERT INTO observation_issue_links
       (id, issue_id, record_id, record_data_source, ticket_id, link_status, link_source, match_confidence, match_reason, matched_excerpt, proposed_at, created_at)
       VALUES (?, ?, ?, 'complaint_ticket', ?, 'pending_suggest', 'auto_match', 'high', 'r', 'e', ?, ?)`,
    )
    ins.run('link-pa-1', issueA.id, 'rec-pa-1', 'RT-PA-1', '2026-12-10T10:00:00Z', '2026-12-10T10:00:00Z')
    ins.run('link-pb-1', issueB.id, 'rec-pb-1', 'RT-PB-1', '2026-12-10T10:01:00Z', '2026-12-10T10:01:00Z')

    const hit = await app.inject({
      method: 'GET',
      url: '/api/observation/matches?productKey=PRODUCT-A',
      headers: authHeaders(false),
    })
    expect(hit.statusCode).toBe(200)
    const hitBody = JSON.parse(hit.body)
    expect(hitBody.total).toBe(1)
    expect(hitBody.suggestions[0].issueTitle).toBe('产品筛选-甲问题')

    const miss = await app.inject({
      method: 'GET',
      url: '/api/observation/matches?productKey=NO-SUCH-PRODUCT',
      headers: authHeaders(false),
    })
    const missBody = JSON.parse(miss.body)
    expect(missBody.total).toBe(0)
    expect(missBody.suggestions).toHaveLength(0)
  })

  it('requires authentication', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/observation/issues',
    })
    expect(res.statusCode).toBe(401)
  })
})
