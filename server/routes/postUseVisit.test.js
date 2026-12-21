import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { buildCustomerKey, stableVisitRecordId } from '../../src/lib/postUseRating/customerVisitImport.js'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-post-use-visit-api-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-post-use-visit-xx'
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

function authHeader(role) {
  return { authorization: `Bearer ${tokens[role]}` }
}

const describeApi = sqliteAvailable ? describe : describe.skip

describeApi('post-use visit API', () => {
  // CI/沙箱环境下动态 import 链路较慢（每个模块加载可达数十秒），放宽 beforeAll 超时
  beforeAll(async () => {
    const { closeDb, getDb } = await import('../db.js')
    closeDb()
    getDb()

    const { createUser } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const editor = await createUser({
      username: 'visit_editor',
      password: 'EditorPass12345!',
      team: '产品运营组',
      role: 'editor',
    })
    const viewer = await createUser({
      username: 'visit_viewer',
      password: 'ViewerPass12345!',
      team: '产品运营组',
      role: 'viewer',
    })
    tokens = { editor: signAccessToken(editor), viewer: signAccessToken(viewer) }

    const { registerAuthHooks } = await import('../middleware.js')
    const { registerPostUseVisitRoutes } = await import('./postUseVisit.js')
    app = Fastify()
    registerAuthHooks(app)
    registerPostUseVisitRoutes(app)
    await app.ready()

    const { storageRepository } = await import('../storageRepository.js')
    storageRepository.putMeta('post_use_visit_records_v1', {
      version: 1,
      updatedAt: new Date().toISOString(),
      records: [
        {
          id: 'visit-abc',
          visitMonth: '2026-09',
          importMonth: '2026-09',
          productName: '弹性公网IP',
          customerName: '客户A',
          customerCode: 'C001',
          visitResult: '客户表示理解',
          internalConclusion: '暂不处理',
          internalEvaluationDetail: '暂不处理',
          remark: '',
          updatedAt: '2026-09-01T00:00:00.000Z',
        },
        {
          id: 'visit-def',
          visitMonth: '2026-08',
          importMonth: '2026-08',
          productName: '云主机',
          customerName: '客户B',
          customerCode: 'C002',
          visitResult: '已解决',
          internalConclusion: '',
          internalEvaluationDetail: '',
          remark: '',
          updatedAt: '2026-08-01T00:00:00.000Z',
        },
      ],
    })

    // 挂接 visit-abc 的用后即评明细（customerVisit 快照），用于验证编辑后回写
    storageRepository.putRecord({
      id: 'rating-001',
      importMonth: '2026-09',
      dataSourceType: 'post_use_rating',
      productName: '弹性公网IP',
      customerName: '客户A',
      customerCode: 'C001',
      ratingScore: 6,
      commentText: '带宽不稳定',
      customerVisit: {
        visitMonth: '2026-09',
        importMonth: '2026-09',
        productName: '弹性公网IP',
        customerName: '客户A',
        customerCode: 'C001',
        visitResult: '客户表示理解',
        internalConclusion: '暂不处理',
        internalEvaluationDetail: '暂不处理',
        remark: '',
      },
    })
  }, 300000)

  afterAll(async () => {
    await app?.close()
    const { closeDb } = await import('../db.js')
    closeDb()
  })

  it('lists visits and filters by multi-month importMonth', async () => {
    const all = await app.inject({
      method: 'GET',
      url: '/api/post-use-visits',
      headers: authHeader('viewer'),
    })
    expect(all.statusCode).toBe(200)
    expect(all.json().items.length).toBe(2)

    const filtered = await app.inject({
      method: 'GET',
      url: '/api/post-use-visits?importMonth=2026-09%E3%80%812026-10',
      headers: authHeader('viewer'),
    })
    expect(filtered.statusCode).toBe(200)
    const items = filtered.json().items
    expect(items.length).toBe(1)
    expect(items[0].id).toBe('visit-abc')
  })

  it('patches internal evaluation and remark with editRecord permission', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-abc',
      headers: authHeader('editor'),
      payload: {
        internalEvaluationDetail: '综合评估后暂不处理',
        remark: '客户为误操作',
        baseUpdatedAt: '2026-09-01T00:00:00.000Z',
      },
    })
    expect(res.statusCode).toBe(200)
    const item = res.json().item
    expect(item.internalEvaluationDetail).toBe('综合评估后暂不处理')
    expect(item.internalConclusion).toBe('综合评估后暂不处理')
    expect(item.remark).toBe('客户为误操作')
    expect(item.updatedAt).not.toBe('2026-09-01T00:00:00.000Z')
  })

  it('marks only changed fields, including the first manual clear, and records the editor', async () => {
    const { storageRepository } = await import('../storageRepository.js')
    const raw = storageRepository.getMeta('post_use_visit_records_v1')
    storageRepository.putMeta('post_use_visit_records_v1', {
      ...raw,
      records: [...raw.records, {
        id: 'visit-manual-diff',
        visitMonth: '2026-11',
        importMonth: '2026-11',
        productName: '云专线',
        customerName: '差异测试客户',
        customerCode: 'DIFF-1',
        internalEvaluationDetail: '',
        internalConclusion: '导入评估',
        assigneeName: '导入经办人',
        remark: '导入备注',
        evaluationSubmitted: true,
        updatedAt: '2026-11-01T00:00:00.000Z',
      }],
    })
    const unchanged = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-manual-diff',
      headers: authHeader('editor'),
      payload: {
        internalEvaluationDetail: '导入评估',
        assigneeName: '导入经办人',
        remark: '导入备注',
        evaluationSubmitted: true,
        baseUpdatedAt: '2026-11-01T00:00:00.000Z',
      },
    })
    expect(unchanged.statusCode).toBe(200)
    expect(unchanged.json().item.manualEditedFields).toBeUndefined()
    expect(unchanged.json().item.updatedAt).toBe('2026-11-01T00:00:00.000Z')

    const cleared = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-manual-diff',
      headers: authHeader('editor'),
      payload: {
        internalEvaluationDetail: '',
        assigneeName: '',
        remark: '导入备注',
        evaluationSubmitted: false,
        baseUpdatedAt: '2026-11-01T00:00:00.000Z',
      },
    })
    expect(cleared.statusCode).toBe(200)
    const item = cleared.json().item
    expect(item.internalEvaluationDetail).toBe('')
    expect(item.assigneeName).toBe('')
    expect(item.remark).toBe('导入备注')
    expect(item.manualEditedFields).toEqual(expect.arrayContaining(['internalEvaluation', 'assigneeName']))
    expect(item.manualEditedFields).not.toContain('remark')
    expect(item.fieldEditMeta.internalEvaluation).toMatchObject({ username: 'visit_editor' })
    expect(item.fieldEditMeta.assigneeName.editedAt).toBeTruthy()
  })

  it('2026-11-05 评估状态流转：evaluationSubmitted 提交往返 + 暂存回退（服务端持久化验证）', async () => {
    // visit-def 评估为空（待评估）→ 暂存（evaluationSubmitted=false + 评估草稿）→ 读回评估中
    const draft = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-def',
      headers: authHeader('editor'),
      payload: {
        internalEvaluationDetail: '草稿：疑似误操作',
        evaluationSubmitted: false,
      },
    })
    expect(draft.statusCode).toBe(200)
    expect(draft.json().item.evaluationSubmitted).toBe(false)
    expect(draft.json().item.internalEvaluationDetail).toBe('草稿：疑似误操作')

    // 提交（evaluationSubmitted=true）→ 读回已评估
    const submit = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-def',
      headers: authHeader('editor'),
      payload: {
        internalEvaluationDetail: '确认误操作，无需优化',
        evaluationSubmitted: true,
      },
    })
    expect(submit.statusCode).toBe(200)
    expect(submit.json().item.evaluationSubmitted).toBe(true)

    // GET 列表读回持久化值（meta 真实写盘验证，非仅响应回显）
    const list = await app.inject({
      method: 'GET',
      url: '/api/post-use-visits?importMonth=2026-08',
      headers: authHeader('viewer'),
    })
    expect(list.statusCode).toBe(200)
    const persisted = list.json().items.find((v) => v.id === 'visit-def')
    expect(persisted.evaluationSubmitted).toBe(true)
    expect(persisted.internalEvaluationDetail).toBe('确认误操作，无需优化')

    // 提交后发现需补充 → 暂存回退为评估中（false 可再次写入，覆盖 true）
    const revert = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-def',
      headers: authHeader('editor'),
      payload: { evaluationSubmitted: false },
    })
    expect(revert.statusCode).toBe(200)
    expect(revert.json().item.evaluationSubmitted).toBe(false)
  })

  // 2026-12-18 设计 D22（D7）：明细只存回访记录 id，编辑回访后不再回写明细上的 customerVisit 快照
  it('does not rewrite customerVisit snapshot on records after editing the visit', async () => {
    const { storageRepository } = await import('../storageRepository.js')
    // 存量明细：带落地前导入时写入的旧 customerVisit 快照
    storageRepository.putRecord({
      id: 'rating-002',
      importMonth: '2026-08',
      dataSourceType: 'post_use_rating',
      productName: '云主机',
      customerName: '客户B',
      customerCode: 'C002',
      ratingScore: 8,
      commentText: '整体可用',
      customerVisit: {
        visitMonth: '2026-08',
        importMonth: '2026-08',
        productName: '云主机',
        customerName: '客户B',
        customerCode: 'C002',
        visitResult: '已解决',
        internalConclusion: '旧评估',
        internalEvaluationDetail: '旧评估',
        remark: '旧备注',
      },
    })
    const beforeRecord = storageRepository.getRecord('rating-002')

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-def',
      headers: authHeader('editor'),
      payload: {
        internalEvaluationDetail: '新评估',
        remark: '新备注',
      },
    })
    expect(res.statusCode).toBe(200)
    // 回访记录本身已更新；响应只有 item 与 autoJudged 两个键（快照回写统计已随 D7 删除）
    expect(res.json().item.internalEvaluationDetail).toBe('新评估')
    expect(Object.keys(res.json()).sort()).toEqual(['autoJudged', 'item'])

    // 明细数据不被改写：updatedAt / recordRevision 与旧快照内容都保持原样
    // （putRecord 每次都会刷新这两个字段，一旦发生回写这里立刻会红）
    const afterRecord = storageRepository.getRecord('rating-002')
    expect(afterRecord.updatedAt).toBe(beforeRecord.updatedAt)
    expect(afterRecord.recordRevision).toBe(beforeRecord.recordRevision)
    expect(afterRecord.customerVisit).toEqual(beforeRecord.customerVisit)
    expect(afterRecord.customerVisit.internalEvaluationDetail).toBe('旧评估')
    expect(afterRecord.customerVisit.remark).toBe('旧备注')
  })

  it('returns 409 when baseUpdatedAt mismatches', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-abc',
      headers: authHeader('editor'),
      payload: {
        remark: 'stale write',
        baseUpdatedAt: '2020-01-01T00:00:00.000Z',
      },
    })
    expect(res.statusCode).toBe(409)
  })

  it('returns 404 for unknown id and 403 for viewer role', async () => {
    const notFound = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-missing',
      headers: authHeader('editor'),
      payload: { remark: 'x' },
    })
    expect(notFound.statusCode).toBe(404)

    const forbidden = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-visits/visit-abc',
      headers: authHeader('viewer'),
      payload: { remark: 'x' },
    })
    expect(forbidden.statusCode).toBe(403)
  })

  // 2026-11-10 需求：预导入写入（清单导出/发送成功 → 回访 tab 待评估态）+ 幂等
  // 用独立身份（2026-07/云监控/C900）避开 beforeAll 的 visit-abc（2026-09/C001/弹性公网IP）——
  // 身份幂等按三元组判定后会与 beforeAll 老记录互撞（用例耦合教训：构造型用例不与他人共享身份）
  it('batch preload creates pending-visit records idempotently with editRecord permission', async () => {
    const preload = await app.inject({
      method: 'POST',
      url: '/api/post-use-visits/batch',
      headers: authHeader('editor'),
      payload: {
        items: [
          { visitMonth: '2026-07', productName: '云监控', customerName: '客户Z', customerCode: 'C900',
            customerFeedback: '7分以下分布：旧问卷*6分*2次；反馈原因：功能有缺失（2）',
            sourceItemKey: 'q:C900:云监控:2026-07', sourceRecordIds: ['r-z-1', 'r-z-2'] },
        ],
      },
    })
    expect(preload.statusCode).toBe(200)
    expect(preload.json().created).toHaveLength(1)
    const created = preload.json().items[0]
    // 预导入态：回访结果/内部评估/经办人为空、评估状态=待评估；客户反馈带入清单行内容（2026-11-10 拍板）
    expect(created.visitResult).toBe('')
    expect(created.internalEvaluationDetail).toBe('')
    expect(created.assigneeName).toBe('')
    expect(created.evaluationSubmitted).toBe(false)
    expect(created.userFeedbackText).toBe('7分以下分布：旧问卷*6分*2次；反馈原因：功能有缺失（2）')
    // D9 / D19 / D19.1：来源字段随记录写入；官网条目 originalTicketId 为空
    expect(created).toMatchObject({
      sourceItemKey: 'q:C900:云监控:2026-07',
      sourceRecordIds: ['r-z-1', 'r-z-2'],
      originalTicketId: '',
    })
    expect(created.id).toBe(stableVisitRecordId('2026-07', '云监控', buildCustomerKey({ customerName: '客户Z', customerCode: 'C900' }), 'q:C900:云监控:2026-07'))

    // 幂等：同一条清单条目 + 同月份再预导入不新增（不覆盖首次内容——含客户反馈）。
    // 2026-12-18 设计 D19：查重按 sourceItemKey + 月份，双方都有 sourceItemKey 时才比较。
    const again = await app.inject({
      method: 'POST',
      url: '/api/post-use-visits/batch',
      headers: authHeader('editor'),
      payload: {
        items: [
          { visitMonth: '2026-07', productName: '云监控', customerName: '客户Z', customerCode: 'C900',
            customerFeedback: '另一份反馈文本', sourceItemKey: 'q:C900:云监控:2026-07' },
        ],
      },
    })
    expect(again.statusCode).toBe(200)
    expect(again.json().created).toHaveLength(0)
    // 幂等跳过 = 首次客户反馈保留
    const listAfter = await app.inject({
      method: 'GET',
      url: '/api/post-use-visits?importMonth=2026-07',
      headers: authHeader('viewer'),
    })
    const preloaded = listAfter.json().items.find((item) => item.customerCode === 'C900')
    expect(preloaded.userFeedbackText).toBe('7分以下分布：旧问卷*6分*2次；反馈原因：功能有缺失（2）')

    // viewer 403 / 空提交 400
    const forbidden = await app.inject({
      method: 'POST',
      url: '/api/post-use-visits/batch',
      headers: authHeader('viewer'),
      payload: { items: [{ visitMonth: '2026-09', productName: 'x', customerName: 'y' }] },
    })
    expect(forbidden.statusCode).toBe(403)
    const empty = await app.inject({
      method: 'POST',
      url: '/api/post-use-visits/batch',
      headers: authHeader('editor'),
      payload: { items: [] },
    })
    expect(empty.statusCode).toBe(400)
  })

  // 2026-12-18 设计 D17/D19/D19.1：一条清单条目一条回访记录
  it('D17/D19 一条清单条目一条回访记录：同身份不同条目各存一条，投诉回访条目写入工单号，旧记录不算重复', async () => {
    const preload = (items) =>
      app.inject({ method: 'POST', url: '/api/post-use-visits/batch', headers: authHeader('editor'), payload: { items } })
    const customer = { visitMonth: '2026-08', productName: '弹性公网IP', customerName: 'D17客户', customerCode: 'D17C' }

    // 同客户同产品同月：官网条目与投诉回访条目是两条清单条目 → 两条回访记录（旧实现会丢掉一条）
    const first = await preload([
      { ...customer, customerFeedback: '官网反馈', sourceItemKey: 'q:D17C:弹性公网IP:2026-08', sourceRecordIds: ['r-d17-q'] },
      { ...customer, customerFeedback: '投诉回访反馈', sourceItemKey: 'c:T-D17', sourceRecordIds: ['r-d17-c'], originalTicketId: 'T-D17' },
    ])
    expect(first.statusCode).toBe(200)
    expect(first.json().created).toHaveLength(2)
    const byKey = Object.fromEntries(first.json().items.map((item) => [item.sourceItemKey, item]))
    expect(byKey['q:D17C:弹性公网IP:2026-08']).toMatchObject({ originalTicketId: '', sourceRecordIds: ['r-d17-q'] })
    // D19.1：投诉回访条目的原工单编号写入「相应投诉工单」，回访 tab 靠它区分同客户的两条记录
    expect(byKey['c:T-D17']).toMatchObject({ originalTicketId: 'T-D17', sourceRecordIds: ['r-d17-c'] })
    expect(byKey['q:D17C:弹性公网IP:2026-08'].id).not.toBe(byKey['c:T-D17'].id)

    // 重复提交同一条清单条目：不新增
    const again = await preload([{ ...customer, customerFeedback: '官网反馈', sourceItemKey: 'q:D17C:弹性公网IP:2026-08' }])
    expect(again.json().created).toHaveLength(0)

    // 落地前的旧记录没有 sourceItemKey：与新记录不算重复（同一条清单条目再次发送会新增一条，设计 §3.6）
    const legacy = await preload([{ ...customer, visitMonth: '2026-09', customerName: 'D17旧客户', customerCode: 'D17OLD', customerFeedback: '旧形态' }])
    expect(legacy.json().created).toHaveLength(1)
    const afterLegacy = await preload([
      { ...customer, visitMonth: '2026-09', customerName: 'D17旧客户', customerCode: 'D17OLD', customerFeedback: '新形态', sourceItemKey: 'q:D17OLD:弹性公网IP:2026-09' },
    ])
    expect(afterLegacy.json().created).toHaveLength(1)
    expect(afterLegacy.json().items[0].sourceItemKey).toBe('q:D17OLD:弹性公网IP:2026-09')
  })

  // 2026-12-20 设计 D7：发送省代表回访时勾选的官网行与短信行合并成一条，身份固定为 q: 键——只勾短信行时
  // 产生的也是 q: 键记录。锁定整条链路：预导入存入的是 q: 记录（不是 s:）→ 省代表回填的行导入后能命中并更新
  // 这条记录。导出表不需要区分官网/短信的列。
  it('D7 只勾短信行：预导入存为 q: 记录，省代表回填的行导入后更新同一条', async () => {
    const customer = { visitMonth: '2026-11', productName: '弹性公网IP', customerName: 'D7短信客户', customerCode: 'D7C' }
    const mergedKey = 'q:D7C:弹性公网IP:2026-11'

    // 存入：前端 collectFollowupExportRows 合并后的行（身份 q: 键，来源 id 含短信记录）
    const preload = await app.inject({
      method: 'POST', url: '/api/post-use-visits/batch', headers: authHeader('editor'),
      payload: { items: [{ ...customer, customerFeedback: '【短信渠道】短信低分反馈', sourceItemKey: mergedKey, sourceRecordIds: ['r-d7-sms'] }] },
    })
    expect(preload.statusCode).toBe(200)
    expect(preload.json().created).toHaveLength(1)
    expect(preload.json().items.map((item) => item.sourceItemKey)).toEqual([mergedKey])
    const visitId = preload.json().items[0].id

    // 导入：省代表回填的行（与导出表同形态，不带工单号、没有区分渠道的列）
    const { executeCustomerVisitImport } = await import('../../src/lib/postUseRating/customerVisitImport.js')
    const { storageRepository } = await import('../storageRepository.js')
    const adapter = {
      getMeta: async (key) => storageRepository.getMeta(key),
      putMeta: async (key, value) => { storageRepository.putMeta(key, value) },
    }
    await executeCustomerVisitImport({
      adapter,
      rows: [{ 数据月份: '2026-11', 产品名称: '弹性公网IP', 客户名称: 'D7短信客户', 客户编码: 'D7C', 回访结果: '短信客户已回访，问题解决' }],
      importMonth: '2026-11',
    })

    const records = storageRepository.getMeta('post_use_visit_records_v1').records
      .filter((item) => item.customerCode === 'D7C')
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      id: visitId,
      sourceItemKey: mergedKey,
      visitResult: '短信客户已回访，问题解决',
      // 来源字段与客户反馈保留原值，不被 Excel 覆盖（D19.3）
      sourceRecordIds: ['r-d7-sms'],
      userFeedbackText: '【短信渠道】短信低分反馈',
    })
    // 全程没有产生 s: 键的回访记录
    expect(storageRepository.getMeta('post_use_visit_records_v1').records.some((item) => String(item.sourceItemKey || '').startsWith('s:'))).toBe(false)
  })

  // 2026-12-18 设计 D22：预导入时把回访记录 id 写到来源明细的 customerVisitId 上（明细只存 id）
  it('D22 预导入写明细 customerVisitId：新建写入、查重跳过指向已存在记录、重复提交后不变', async () => {
    const { storageRepository } = await import('../storageRepository.js')
    const preload = (items) =>
      app.inject({ method: 'POST', url: '/api/post-use-visits/batch', headers: authHeader('editor'), payload: { items } })
    const base = { visitMonth: '2026-10', productName: '云监控', customerName: 'D22客户', customerCode: 'D22C' }
    // 三类来源明细各一条：官网 r-d22-web、短信 r-d22-sms、投诉回访工单 r-d22-case
    storageRepository.putRecord({ id: 'r-d22-web', importMonth: '2026-10', dataSourceType: 'post_use_rating', productName: '云监控', customerName: 'D22客户', customerCode: 'D22C', ratingScore: 5, commentText: '官网低分' })
    storageRepository.putRecord({ id: 'r-d22-sms', importMonth: '2026-10', dataSourceType: 'post_use_rating', productName: '云监控', customerName: 'D22客户', customerCode: 'D22C', ratingScore: 4, commentText: '短信低分' })
    storageRepository.putRecord({ id: 'r-d22-case', importMonth: '2026-10', dataSourceType: 'post_use_rating', productName: '云监控', customerName: 'D22客户', customerCode: 'D22C', ratingScore: null, commentText: '投诉回访工单' })

    // ① 官网条目：一条清单条目对应两条明细 → 两条明细写同一个 customerVisitId
    const web = await preload([{ ...base, sourceItemKey: 'q:D22C:云监控:2026-10', sourceRecordIds: ['r-d22-web', 'r-d22-sms'] }])
    expect(web.statusCode).toBe(200)
    const webVisitId = web.json().items[0].id
    expect(web.json().linkedRecords).toBe(2)
    expect(storageRepository.getRecord('r-d22-web')?.customerVisitId).toBe(webVisitId)
    expect(storageRepository.getRecord('r-d22-sms')?.customerVisitId).toBe(webVisitId)

    // ② 投诉回访条目：回访工单记录上 customerVisitId 等于新建回访记录 id
    const caseRes = await preload([{ ...base, sourceItemKey: 'c:T-D22', sourceRecordIds: ['r-d22-case'], originalTicketId: 'T-D22' }])
    expect(caseRes.statusCode).toBe(200)
    const caseVisitId = caseRes.json().items[0].id
    expect(storageRepository.getRecord('r-d22-case')?.customerVisitId).toBe(caseVisitId)

    // ③ 重复提交同一条清单条目：不新增记录，明细上的 id 不变
    const again = await preload([{ ...base, sourceItemKey: 'q:D22C:云监控:2026-10', sourceRecordIds: ['r-d22-web', 'r-d22-sms'] }])
    expect(again.json().created).toHaveLength(0)
    expect(storageRepository.getRecord('r-d22-web')?.customerVisitId).toBe(webVisitId)

    // ④ 来源 id 里有不存在的 id：不报错，只写命中的那条；linkedRecords 只计实际改写数
    storageRepository.putRecord({ id: 'r-d22-partial', importMonth: '2026-10', dataSourceType: 'post_use_rating', productName: '云监控', customerName: 'D22客户2', customerCode: 'D22C2', ratingScore: 3, commentText: '部分命中' })
    const partial = await preload([{ ...base, customerName: 'D22客户2', customerCode: 'D22C2', sourceItemKey: 'q:D22C2:云监控:2026-10', sourceRecordIds: ['r-d22-partial', 'no-such-record'] }])
    expect(partial.statusCode).toBe(200)
    expect(partial.json().linkError).toBeNull()
    expect(partial.json().linkedRecords).toBe(1)
    expect(storageRepository.getRecord('r-d22-partial')?.customerVisitId).toBe(partial.json().items[0].id)

    // ⑤ 没有 sourceRecordIds 的旧形态条目：正常建记录，明细不动
    const legacy = await preload([{ ...base, customerName: 'D22旧客户', customerCode: 'D22OLD', sourceItemKey: 'q:D22OLD:云监控:2026-10' }])
    expect(legacy.json().created).toHaveLength(1)
    expect(legacy.json().linkedRecords).toBe(0)
  })

  // 2026-11-10 需求③：删除回访 → 联动清 dispatch 已纳入标记 + decisions 勾选重置（editRecord 权限）
  it('delete clears dispatch marks and resets visit decisions with editRecord permission', async () => {
    const { getDb } = await import('../db.js')
    const { postUseVisitDispatchRepository } = await import('../postUseVisitDispatchRepository.js')
    // 造联动前提：预导入记录（独立身份 2026-07/云专线/C901——避开 beforeAll 的 visit-abc/visit-def
    // 与幂等用例的 C900，身份幂等按三元组判定）+ dispatch 标记 + decisions 勾选
    const preload = await app.inject({
      method: 'POST',
      url: '/api/post-use-visits/batch',
      headers: authHeader('editor'),
      payload: { items: [{ visitMonth: '2026-07', productName: '云专线', customerName: '客户Y', customerCode: 'C901' }] },
    })
    expect(preload.statusCode).toBe(200)
    expect(preload.json().created).toHaveLength(1)
    const preloadId = preload.json().created[0]
    postUseVisitDispatchRepository.markMany([
      {
        itemKey: 'q:C901:云专线:2026-07',
        sourceType: 'questionnaire',
        dispatchedVia: 'export',
        customerName: '客户Y',
        productName: '云专线',
        importMonth: '2026-07',
      },
    ])
    getDb()
      .prepare(`INSERT OR REPLACE INTO post_use_callback_decisions (item_key, payload) VALUES (?, ?)`)
      .run(
        'q:C901:云专线:2026-07',
        JSON.stringify({ itemKey: 'q:C901:云专线:2026-07', sourceType: 'questionnaire', needCustomerVisit: true, needInternalTrace: false }),
      )

    // 删除预导入记录（含 viewer 403 验证）
    const forbidden = await app.inject({
      method: 'DELETE',
      url: `/api/post-use-visits/${preloadId}`,
      headers: authHeader('viewer'),
    })
    expect(forbidden.statusCode).toBe(403)

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/post-use-visits/${preloadId}`,
      headers: authHeader('editor'),
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().clearedDispatch).toBe(1)
    expect(res.json().clearedDecisions).toBe(1)

    // dispatch 标记已清、decisions 勾选已重置
    const dispatchLeft = postUseVisitDispatchRepository.list().filter((item) => item.itemKey === 'q:C901:云专线:2026-07')
    expect(dispatchLeft).toHaveLength(0)
    const decisionRow = getDb()
      .prepare(`SELECT payload FROM post_use_callback_decisions WHERE item_key = ?`)
      .get('q:C901:云专线:2026-07')
    expect(JSON.parse(decisionRow.payload).needCustomerVisit).toBe(false)

    // 批量删除（对 visit-abc 原有记录）
    const batch = await app.inject({
      method: 'POST',
      url: '/api/post-use-visits/batch-delete',
      headers: authHeader('editor'),
      payload: { ids: ['visit-abc'] },
    })
    expect(batch.statusCode).toBe(200)
    expect(batch.json().deleted).toBe(1)

    // 404：删除不存在
    const missing = await app.inject({
      method: 'DELETE',
      url: '/api/post-use-visits/visit-missing',
      headers: authHeader('editor'),
    })
    expect(missing.statusCode).toBe(404)
  })

  // 2026-12-18 设计 D19/D22（D6）：删除联动按条目精确匹配 + 按 id 摘除明细
  it('D6 删除联动按 sourceItemKey 精确匹配：只清自己的标记与勾选，按 customerVisitId 摘除明细', async () => {
    const { getDb } = await import('../db.js')
    const { storageRepository } = await import('../storageRepository.js')
    const { postUseVisitDispatchRepository } = await import('../postUseVisitDispatchRepository.js')
    const preload = (items) =>
      app.inject({ method: 'POST', url: '/api/post-use-visits/batch', headers: authHeader('editor'), payload: { items } })
    const identity = { visitMonth: '2026-11', productName: '云监控', customerName: 'D6客户', customerCode: 'D6C' }

    // 同身份两条清单条目：官网 q: 与投诉回访 c:，各带一条明细
    storageRepository.putRecord({ id: 'r-d6-web', importMonth: '2026-11', dataSourceType: 'post_use_rating', productName: '云监控', customerName: 'D6客户', customerCode: 'D6C', ratingScore: 5, commentText: '官网' })
    storageRepository.putRecord({ id: 'r-d6-case', importMonth: '2026-11', dataSourceType: 'post_use_rating', productName: '云监控', customerName: 'D6客户', customerCode: 'D6C', ratingScore: null, commentText: '投诉工单' })
    const res = await preload([
      { ...identity, sourceItemKey: 'q:D6C:云监控:2026-11', sourceRecordIds: ['r-d6-web'] },
      { ...identity, sourceItemKey: 'c:T-D6', sourceRecordIds: ['r-d6-case'], originalTicketId: 'T-D6' },
    ])
    expect(res.json().created).toHaveLength(2)
    const webVisit = res.json().items.find((item) => item.sourceItemKey === 'q:D6C:云监控:2026-11')
    const caseVisit = res.json().items.find((item) => item.sourceItemKey === 'c:T-D6')
    // 两条条目都已纳入 + 已勾选
    postUseVisitDispatchRepository.markMany([
      { itemKey: 'q:D6C:云监控:2026-11', sourceType: 'questionnaire', dispatchedVia: 'mail', customerName: 'D6客户', productName: '云监控', importMonth: '2026-11' },
      { itemKey: 'c:T-D6', sourceType: 'callback', dispatchedVia: 'mail', customerName: 'D6客户', productName: '云监控', importMonth: '2026-11' },
    ])
    const putDecision = (itemKey) =>
      getDb().prepare(`INSERT OR REPLACE INTO post_use_callback_decisions (item_key, payload) VALUES (?, ?)`)
        .run(itemKey, JSON.stringify({ itemKey, sourceType: 'questionnaire', needCustomerVisit: true, needInternalTrace: false }))
    putDecision('q:D6C:云监控:2026-11')
    putDecision('c:T-D6')
    expect(storageRepository.getRecord('r-d6-web')?.customerVisitId).toBe(webVisit.id)
    expect(storageRepository.getRecord('r-d6-case')?.customerVisitId).toBe(caseVisit.id)

    // 删除官网条目的回访记录：只清 q: 的标记与勾选；c: 的保持不动
    const delWeb = await app.inject({ method: 'DELETE', url: `/api/post-use-visits/${webVisit.id}`, headers: authHeader('editor') })
    expect(delWeb.statusCode).toBe(200)
    expect(delWeb.json()).toMatchObject({ detached: 1, clearedDispatch: 1, clearedDecisions: 1, linkageError: null })
    const keysLeft = postUseVisitDispatchRepository.list().map((item) => item.itemKey)
    expect(keysLeft).toContain('c:T-D6')
    expect(keysLeft).not.toContain('q:D6C:云监控:2026-11')
    const decisionOf = (itemKey) => JSON.parse(getDb().prepare(`SELECT payload FROM post_use_callback_decisions WHERE item_key = ?`).get(itemKey).payload)
    expect(decisionOf('q:D6C:云监控:2026-11').needCustomerVisit).toBe(false)
    expect(decisionOf('c:T-D6').needCustomerVisit).toBe(true)
    // 明细：被删记录对应的 id 已摘除；同身份另一条的明细不受影响
    expect(storageRepository.getRecord('r-d6-web')?.customerVisitId).toBeUndefined()
    expect(storageRepository.getRecord('r-d6-case')?.customerVisitId).toBe(caseVisit.id)

    // 批量删除投诉回访条目的记录：c: 键的标记与勾选同样被清（旧实现按 q: 前缀匹配，c: 键清不到）
    const delBatch = await app.inject({ method: 'POST', url: '/api/post-use-visits/batch-delete', headers: authHeader('editor'), payload: { ids: [caseVisit.id] } })
    expect(delBatch.statusCode).toBe(200)
    expect(delBatch.json()).toMatchObject({ deleted: 1, detached: 1, clearedDispatch: 1, clearedDecisions: 1, linkageError: null })
    expect(postUseVisitDispatchRepository.list().map((item) => item.itemKey)).not.toContain('c:T-D6')
    expect(decisionOf('c:T-D6').needCustomerVisit).toBe(false)
    expect(storageRepository.getRecord('r-d6-case')?.customerVisitId).toBeUndefined()
  })
})
