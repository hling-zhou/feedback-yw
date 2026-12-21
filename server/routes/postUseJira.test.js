import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Fastify from 'fastify'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-post-use-jira-api-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-post-use-jira-xx'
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

describeApi('post-use jira API', () => {
  beforeAll(async () => {
    const { closeDb, getDb } = await import('../db.js')
    closeDb()
    getDb()

    const { createUser } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const editor = await createUser({
      username: 'jira_editor',
      password: 'EditorPass12345!',
      team: '产品运营组', // TEAMS 枚举收紧后旧值'测试'会让 createUser 抛错，换合法枚举（修复既有 broken）
      role: 'editor',
    })
    tokens = { editor: signAccessToken(editor) }

    // E1：来源记录接口按 view 权限开放，viewer 可读
    const viewer = await createUser({
      username: 'jira_viewer',
      password: 'ViewerPass12345!',
      team: '产品运营组',
      role: 'viewer',
    })
    tokens.viewer = signAccessToken(viewer)

    const { registerAuthHooks } = await import('../middleware.js')
    const { registerPostUseJiraRoutes } = await import('./postUseJira.js')
    app = Fastify()
    registerAuthHooks(app)
    registerPostUseJiraRoutes(app)
    await app.ready()
  })

  afterAll(async () => {
    await app?.close()
    const { closeDb } = await import('../db.js')
    closeDb()
  })

  it('upserts callback decisions and archives jira items without duplicating itemKey', async () => {
    const decisionRes = await app.inject({
      method: 'PUT',
      url: '/api/post-use-callback-decisions',
      headers: authHeader('editor'),
      payload: {
        items: [
          {
            itemKey: 'q:C1:弹性公网IP',
            sourceType: 'questionnaire',
            needCustomerVisit: true,
            needInternalTrace: true,
          },
        ],
      },
    })
    expect(decisionRes.statusCode).toBe(200)
    expect(decisionRes.json().items[0]).toMatchObject({
      itemKey: 'q:C1:弹性公网IP',
      needInternalTrace: true,
    })

    const payload = {
      items: [
        {
          itemKey: 'q:C1:弹性公网IP',
          sourceType: 'questionnaire',
          importMonth: '2026-06',
          customerName: '中国铁塔',
          customerCode: 'C1',
          productName: '弹性公网IP',
          customerFeedback: '7分以下分布：旧问卷*6分*1次',
        },
      ],
    }
    const first = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
      payload,
    })
    expect(first.statusCode).toBe(200)
    const firstItem = first.json().items[0]
    expect(firstItem.status).toBe('待处理')

    // 2026-11-05 状态枚举改名：旧值"进行中"经 normalizePostUseJiraStatus 归一为"处理中"（alias 映射回归）
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/post-use-jira/${firstItem.id}`,
      headers: authHeader('editor'),
      payload: { jiraTicket: 'JIRA-9', status: '进行中', progress: '已提单', customerName: '黑客' },
    })
    expect(patched.json().item).toMatchObject({
      jiraTicket: 'JIRA-9',
      status: '处理中',
      progress: '已提单',
      customerName: '中国铁塔',
      progressEditMeta: { username: 'jira_editor' },
    })
    const originalEditor = patched.json().item.progressEditMeta
    const unchangedProgress = await app.inject({
      method: 'PATCH',
      url: '/api/post-use-jira/' + firstItem.id,
      headers: authHeader('editor'),
      payload: { progress: '已提单', status: '处理中' },
    })
    expect(unchangedProgress.json().item.progressEditMeta).toEqual(originalEditor)

    const second = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
      payload: {
        items: [
          {
            ...payload.items[0],
            customerFeedback: '更新后的客户反馈',
          },
        ],
      },
    })
    expect(second.statusCode).toBe(200)
    expect(second.json().items).toHaveLength(1)
    expect(second.json().items[0]).toMatchObject({
      id: firstItem.id,
      customerFeedback: '更新后的客户反馈',
      jiraTicket: 'JIRA-9',
      status: '处理中',
      progress: '已提单',
      progressEditMeta: originalEditor,
    })

    const listed = await app.inject({
      method: 'GET',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
    })
    expect(listed.json().total).toBe(1)
  })

  it('D9 存档带 sourceRecordIds：同一 itemKey 再次存档取并集（保留原顺序、新 id 追加在后）', async () => {
    const itemKey = 'q:D9CUST:弹性公网IP:2026-07'
    const base = {
      itemKey,
      sourceType: 'questionnaire',
      importMonth: '2026-07',
      customerName: 'D9来源客户',
      customerCode: 'D9CUST',
      productName: '弹性公网IP',
      customerFeedback: '7分以下分布：D9*5分*1次',
    }
    const first = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
      payload: { items: [{ ...base, sourceRecordIds: ['r-d9-a', 'r-d9-b'] }] },
    })
    expect(first.statusCode).toBe(200)
    expect(first.json().items[0].sourceRecordIds).toEqual(['r-d9-a', 'r-d9-b'])

    // 第二次存档：带一个重复 id 和一个新 id → 并集，不能整体替换成 ['r-d9-b', 'r-d9-c']
    const second = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
      payload: { items: [{ ...base, sourceRecordIds: ['r-d9-b', 'r-d9-c'] }] },
    })
    expect(second.statusCode).toBe(200)
    expect(second.json().items[0]).toMatchObject({
      id: first.json().items[0].id,
      sourceRecordIds: ['r-d9-a', 'r-d9-b', 'r-d9-c'],
    })

    // 第三次存档不带该字段（旧形态客户端）→ 已有 id 不丢
    const third = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
      payload: { items: [base] },
    })
    expect(third.json().items[0].sourceRecordIds).toEqual(['r-d9-a', 'r-d9-b', 'r-d9-c'])

    // 列表读出的是落库 payload；归一化对非数组/空值归一为 []
    const listed = await app.inject({
      method: 'GET',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
    })
    const saved = listed.json().items.find((item) => item.itemKey === itemKey)
    expect(saved?.sourceRecordIds).toEqual(['r-d9-a', 'r-d9-b', 'r-d9-c'])
    expect(listed.json().items.find((item) => item.itemKey === 'q:C1:弹性公网IP')?.sourceRecordIds).toEqual([])
  })

  it('需求8：visit dispatch 标记不可逆且幂等（重复标记保留首次时间与来源）', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/post-use-visit-dispatch',
      headers: authHeader('editor'),
      payload: {
        items: [
          {
            itemKey: 'q:C9:弹性公网IP',
            sourceType: 'questionnaire',
            dispatchedVia: 'export',
            customerName: '回访客户甲',
            productName: '弹性公网IP',
            importMonth: '2026-07',
          },
        ],
      },
    })
    expect(first.statusCode).toBe(200)
    expect(first.json().items).toEqual([{ itemKey: 'q:C9:弹性公网IP' }])

    const repeat = await app.inject({
      method: 'POST',
      url: '/api/post-use-visit-dispatch',
      headers: authHeader('editor'),
      payload: {
        items: [
          {
            itemKey: 'q:C9:弹性公网IP',
            sourceType: 'questionnaire',
            dispatchedVia: 'mail', // 换出口再标 → 应被忽略，保留首次 export
          },
        ],
      },
    })
    expect(repeat.statusCode).toBe(200)
    expect(repeat.json().items).toEqual([])

    const listed = await app.inject({
      method: 'GET',
      url: '/api/post-use-visit-dispatch',
      headers: authHeader('editor'),
    })
    expect(listed.json().items).toHaveLength(1)
    expect(listed.json().items[0]).toMatchObject({
      itemKey: 'q:C9:弹性公网IP',
      dispatchedVia: 'export',
    })
    // 保留首次标记时间
    expect(listed.json().items[0].dispatchedAt).toBeTruthy()

    // 空提交 400
    const empty = await app.inject({
      method: 'POST',
      url: '/api/post-use-visit-dispatch',
      headers: authHeader('editor'),
      payload: { items: [] },
    })
    expect(empty.statusCode).toBe(400)
  })

  it('#6 删除归档条目联动取消勾选：同前缀且月份被包含的 trace 勾选置 false，异客户不受影响', async () => {
    // 准备：三个客户的决策——C1 季度键勾选、C1 月子集键勾选、C2 同月勾选（对照组）
    const put = await app.inject({
      method: 'PUT',
      url: '/api/post-use-callback-decisions',
      headers: authHeader('editor'),
      payload: {
        items: [
          { itemKey: 'q:C1:弹性公网IP:2026-08|2026-09', sourceType: 'questionnaire', needInternalTrace: true, needCustomerVisit: true },
          { itemKey: 'q:C1:弹性公网IP:2026-08', sourceType: 'questionnaire', needInternalTrace: true, needCustomerVisit: false },
          { itemKey: 'q:C2:弹性公网IP:2026-08', sourceType: 'questionnaire', needInternalTrace: true, needCustomerVisit: true },
        ],
      },
    })
    expect(put.statusCode).toBe(200)

    // 归档 C1 季度键条目（月份并集 08|09）
    const archived = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
      payload: {
        items: [
          {
            itemKey: 'q:C1:弹性公网IP:2026-08|2026-09',
            sourceType: 'questionnaire',
            importMonth: '2026-08、2026-09',
            customerName: '客户C1',
            customerCode: 'C1',
            productName: '弹性公网IP',
          },
        ],
      },
    })
    expect(archived.statusCode).toBe(200)
    const archivedItem = archived.json().items[0]

    // 删除该归档条目 → 联动取消勾选
    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/post-use-jira/${archivedItem.id}`,
      headers: authHeader('editor'),
    })
    expect(deleted.statusCode).toBe(200)

    // 决策读取：C1 两个键的 needInternalTrace 均已置 false（季度键精确命中 + 月子集键被包含命中）
    const decisions = await app.inject({
      method: 'GET',
      url: '/api/post-use-callback-decisions',
      headers: authHeader('editor'),
    })
    const byKey = new Map(decisions.json().items.map((item) => [item.itemKey, item]))
    expect(byKey.get('q:C1:弹性公网IP:2026-08|2026-09')?.needInternalTrace).toBe(false)
    expect(byKey.get('q:C1:弹性公网IP:2026-08')?.needInternalTrace).toBe(false)
    // C2 同月但异前缀 → 不受影响
    expect(byKey.get('q:C2:弹性公网IP:2026-08')?.needInternalTrace).toBe(true)
    // 省代表回访维度不被归档删除触碰
    expect(byKey.get('q:C1:弹性公网IP:2026-08|2026-09')?.needCustomerVisit).toBe(true)
  })

  it('#19 归档即清勾选：archiveMany 后 needInternalTrace 联动置 false（月子集键+needCustomerVisit 不受影响）', async () => {
    // 准备：月键勾选 trace
    const put = await app.inject({
      method: 'PUT',
      url: '/api/post-use-callback-decisions',
      headers: authHeader('editor'),
      payload: {
        items: [
          { itemKey: 'q:C9:云监控:2026-10', sourceType: 'questionnaire', needInternalTrace: true, needCustomerVisit: true },
        ],
      },
    })
    expect(put.statusCode).toBe(200)

    // 归档同前缀季度键条目（月份并集覆盖勾选月）
    const archived = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
      payload: {
        items: [
          {
            itemKey: 'q:C9:云监控:2026-09|2026-10',
            sourceType: 'questionnaire',
            importMonth: '2026-09、2026-10',
            customerName: '客户C9',
            customerCode: 'C9',
            productName: '云监控',
          },
        ],
      },
    })
    expect(archived.statusCode).toBe(200)

    // 归档后：勾选月(10月)被季度键(09|10)包含 → needInternalTrace 联动清 false
    const decisions = await app.inject({
      method: 'GET',
      url: '/api/post-use-callback-decisions',
      headers: authHeader('editor'),
    })
    const byKey = new Map(decisions.json().items.map((item) => [item.itemKey, item]))
    expect(byKey.get('q:C9:云监控:2026-10')?.needInternalTrace).toBe(false)
    // 省代表回访维度不被归档触碰
    expect(byKey.get('q:C9:云监控:2026-10')?.needCustomerVisit).toBe(true)
  })

  it('回导 Excel 记录可新增、更新且重导不会重复创建记录或举措', async () => {
    const record = {
      rowNumber: 2,
      importMonth: '2026-11',
      customerName: '导入测试客户',
      customerCode: 'C-IMPORT-UNIQUE',
      loginAccountName: '',
      productName: '云专线',
      customerFeedback: '反馈内容',
      recommendedReason: '需回溯',
      originalTicketId: '',
      assigneeName: 'jira_editor',
      status: '处理中',
      progress: '正在排查',
      actions: [{ content: '增加告警规则', detail: '覆盖误报场景', scheduleAt: '' }],
    }
    const send = (items) => app.inject({
      method: 'POST',
      url: '/api/post-use-jira/import',
      headers: authHeader('editor'),
      payload: { items },
    })

    const created = await send([record])
    expect(created.statusCode).toBe(200)
    expect(created.json()).toMatchObject({ created: 1, updated: 0, actionsCreated: 1 })
    const first = await app.inject({ method: 'GET', url: '/api/post-use-jira?limit=500', headers: authHeader('editor') })
    const item = first.json().items.find((entry) => entry.customerCode === record.customerCode)
    expect(item).toMatchObject({
      itemKey: 'q:C-IMPORT-UNIQUE:云专线:2026-11',
      status: '处理中',
      progress: '正在排查',
      assigneeName: 'jira_editor',
    })
    expect(item.assigneeId).toBeTruthy()
    expect(item.actionIds).toHaveLength(1)

    // 11-27 二次修复：导入创建的举措问题快照 = 导入行客户反馈（fill-if-empty 与 addPostUseAction 同构）
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const importedAction = actionItemRepository.getActionItem(item.actionIds[0])
    expect(importedAction?.painPointSnapshot).toBe('反馈内容')

    const repeated = await send([record])
    expect(repeated.statusCode).toBe(200)
    expect(repeated.json()).toMatchObject({ created: 0, updated: 0, unchanged: 1, actionsCreated: 0 })

    const changed = await send([{ ...record, status: '已处理', progress: '排查完毕' }])
    expect(changed.statusCode).toBe(200)
    expect(changed.json()).toMatchObject({ created: 0, updated: 1, actionsCreated: 0 })
    const final = await app.inject({ method: 'GET', url: '/api/post-use-jira?limit=500', headers: authHeader('editor') })
    const matches = final.json().items.filter((entry) => entry.customerCode === record.customerCode)
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({ id: item.id, status: '已处理', progress: '排查完毕' })
    expect(matches[0].actionIds).toEqual(item.actionIds)

    const rejected = await send([{ ...record, rowNumber: 3, status: '未知状态' }])
    expect(rejected.statusCode).toBe(400)
    expect(rejected.json().errors[0]).toMatchObject({ row: 3 })

    const atomicCode = 'C-IMPORT-ATOMIC-UNIQUE'
    const mixed = await send([
      { ...record, rowNumber: 4, customerCode: atomicCode },
      { ...record, rowNumber: 5, customerCode: 'C-IMPORT-INVALID-UNIQUE', status: '未知状态' },
    ])
    expect(mixed.statusCode).toBe(400)
    const afterMixed = await app.inject({ method: 'GET', url: '/api/post-use-jira?limit=500', headers: authHeader('editor') })
    expect(afterMixed.json().items.some((entry) => entry.customerCode === atomicCode)).toBe(false)
  })

  it('回导时兼容无月份的旧归档键，保留原记录 ID', async () => {
    const legacy = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira',
      headers: authHeader('editor'),
      payload: { items: [{
        itemKey: 'q:C-LEGACY-IMPORT:云监控',
        importMonth: '2026-08',
        customerName: '旧键客户',
        customerCode: 'C-LEGACY-IMPORT',
        productName: '云监控',
      }] },
    })
    expect(legacy.statusCode).toBe(200)
    const oldId = legacy.json().items[0].id
    const imported = await app.inject({
      method: 'POST',
      url: '/api/post-use-jira/import',
      headers: authHeader('editor'),
      payload: { items: [{
        rowNumber: 2,
        importMonth: '2026-08',
        customerName: '旧键客户',
        customerCode: 'C-LEGACY-IMPORT',
        loginAccountName: '',
        productName: '云监控',
        customerFeedback: '回导更新',
        recommendedReason: '',
        originalTicketId: '',
        assigneeName: '',
        status: '已处理',
        progress: '完成排查',
        actions: [],
      }] },
    })
    expect(imported.statusCode).toBe(200)
    expect(imported.json()).toMatchObject({ created: 0, updated: 1 })
    const listed = await app.inject({ method: 'GET', url: '/api/post-use-jira?limit=500', headers: authHeader('editor') })
    const matches = listed.json().items.filter((item) => item.customerCode === 'C-LEGACY-IMPORT')
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({ id: oldId, itemKey: 'q:C-LEGACY-IMPORT:云监控', status: '已处理' })
  })

  describe('E1 来源记录接口 POST /api/post-use-source-records/resolve（设计 §5.3）', () => {
    /** @param {string[]} recordIds @param {string} [role] */
    const resolve = (recordIds, role = 'editor') =>
      app.inject({ method: 'POST', url: '/api/post-use-source-records/resolve', headers: authHeader(role), payload: { recordIds } })

    it('① 按 id 取到并按来源分三组；viewer 可读；响应不含 rawText 等大字段', async () => {
      const { storageRepository } = await import('../storageRepository.js')
      const base = { importMonth: '2026-10', dataSourceType: 'post_use_rating', productName: '云监控', customerName: 'E1客户', customerCode: 'E1C', tenantId: 'default' }
      storageRepository.putRecord({ ...base, id: 'e1-web', channel: 'console', createdAt: '2026-10-01 09:00:00', surveyName: '控制台评分', feedbackReasonTexts: ['卡顿'], rawText: 'RAW-TEXT-MUST-LEAK' })
      storageRepository.putRecord({ ...base, id: 'e1-cb', channel: 'callback', followUpTicketId: 'FH-E1', originalTicketId: 'GD-E1', lowScoreReason: '处理慢', rawText: 'RAW-TEXT-MUST-LEAK' })
      storageRepository.putRecord({ ...base, id: 'e1-sms', channel: 'sms', scene: '使用', commentText: '短信原话', rawText: 'RAW-TEXT-MUST-LEAK' })

      const res = await resolve(['e1-web', 'e1-cb', 'e1-sms'], 'viewer')
      expect(res.statusCode).toBe(200)
      const { groups } = res.json()
      expect(groups.map((g) => g.sourceType)).toEqual(['questionnaire', 'callback', 'sms'])
      expect(groups[0].records[0]).toMatchObject({ id: 'e1-web', channel: 'console', surveyName: '控制台评分', feedbackReasons: ['卡顿'] })
      expect(groups[1].records[0]).toMatchObject({ followUpTicketId: 'FH-E1', originalTicketId: 'GD-E1', lowScoreReason: '处理慢' })
      expect(groups[2].records[0]).toMatchObject({ channel: 'sms', scene: '使用' })
      expect(res.body).not.toContain('RAW-TEXT-MUST-LEAK')
    })

    it('② id 不存在时该 id 不出现（其余照常返回）；全部不存在则返回空分组', async () => {
      const { storageRepository } = await import('../storageRepository.js')
      storageRepository.putRecord({ id: 'e1-exist', importMonth: '2026-10', dataSourceType: 'post_use_rating', productName: '云监控', customerName: 'E1客户', channel: 'console' })
      const partial = await resolve(['e1-exist', 'e1-missing'])
      expect(partial.statusCode).toBe(200)
      const ids = partial.json().groups.flatMap((g) => g.records.map((r) => r.id))
      expect(ids).toEqual(['e1-exist'])
      const none = await resolve(['e1-missing-a', 'e1-missing-b'])
      expect(none.statusCode).toBe(200)
      expect(none.json()).toEqual({ groups: [] })
    })

    it('③ recordIds 为空 / 缺失 / 非数组 → 返回空分组且不查库', async () => {
      for (const payload of [{ recordIds: [] }, { recordIds: ['', '  '] }, {}, { recordIds: 'not-an-array' }]) {
        const res = await app.inject({ method: 'POST', url: '/api/post-use-source-records/resolve', headers: authHeader('editor'), payload })
        expect(res.statusCode).toBe(200)
        expect(res.json()).toEqual({ groups: [] })
      }
    })

    it('④ 权限：未登录 → 401（四个角色都有 view，故 403 只出现在 API Key 访问路径）', async () => {
      const anonymous = await app.inject({ method: 'POST', url: '/api/post-use-source-records/resolve', payload: { recordIds: ['e1-exist'] } })
      expect(anonymous.statusCode).toBe(401)
    })
  })
})
