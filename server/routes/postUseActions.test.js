import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Fastify from 'fastify'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-post-use-actions-api-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-post-use-actions'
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

const describeApi = sqliteAvailable ? describe : describe.skip

describeApi('post-use multiple actions API', () => {
  /** @type {import('fastify').FastifyInstance} */
  let app
  let traceId
  let legacyActionId
  let editorToken
  let viewerToken
  let adminToken

  const editorHeaders = () => ({ authorization: `Bearer ${editorToken}` })
  const viewerHeaders = () => ({ authorization: `Bearer ${viewerToken}` })
  const adminHeaders = () => ({ authorization: `Bearer ${adminToken}` })

  beforeAll(async () => {
    const { closeDb, getDb } = await import('../db.js')
    closeDb()
    getDb()
    const { createUser } = await import('../users.js')
    const { signAccessToken } = await import('../auth.js')
    const editor = await createUser({
      username: 'action_editor', password: 'EditorPass12345!', team: '产品运营组', role: 'editor',
    })
    const viewer = await createUser({
      username: 'action_viewer', password: 'ViewerPass12345!', team: '产品运营组', role: 'viewer',
    })
    const admin = await createUser({
      username: 'action_admin', password: 'AdminPass12345!', team: '产品运营组', role: 'admin',
    })
    editorToken = signAccessToken(editor)
    viewerToken = signAccessToken(viewer)
    adminToken = signAccessToken(admin)

    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    traceId = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-C1:云专线:2026-10', importMonth: '2026-10',
      productName: '云专线', customerName: '举措客户A', customerCode: 'ACTION-C1',
    }])[0].id
    const legacyTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-OLD:云专线:2026-09', importMonth: '2026-09',
      productName: '云专线', customerName: '旧关联客户', customerCode: 'ACTION-OLD',
    }])[0]
    const { validateActionItemCreate } = await import('../../src/domain/actionItem.js')
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const validated = validateActionItemCreate({ content: '旧版回访举措' })
    if (!validated.ok) throw new Error(validated.error)
    const { source: _legacySource, ...legacyItem } = validated.item
    actionItemRepository.putActionItem(legacyItem)
    legacyActionId = legacyItem.id
    postUseJiraRepository.patch(legacyTrace.id, { actionId: legacyActionId })
    const { storageRepository } = await import('../storageRepository.js')
    storageRepository.putMeta('post_use_visit_records_v1', {
      version: 1,
      records: [{
        id: 'action-visit-1', importMonth: '2026-10', visitMonth: '2026-10',
        productName: '云专线', customerName: '举措客户B', customerCode: 'ACTION-C2',
        actionIds: [], actionId: '', updatedAt: '2026-10-01T00:00:00.000Z',
      }],
    })

    const { registerAuthHooks } = await import('../middleware.js')
    const { registerPostUseActionRoutes } = await import('./postUseActions.js')
    const { registerActionRoutes } = await import('./actions.js')
    app = Fastify()
    registerAuthHooks(app)
    registerActionRoutes(app)
    registerPostUseActionRoutes(app)
    await app.ready()
  })

  afterAll(async () => {
    await app?.close()
    const { closeDb } = await import('../db.js')
    closeDb()
  })

  it('adds two actions, reuses one on a visit, and removes only one link', async () => {
    const url = `/api/post-use-actions/trace/${traceId}`
    const first = await app.inject({
      method: 'POST', url, headers: editorHeaders(),
      payload: { newAction: { content: '完善开通校验', detail: '补充错误提示' } },
    })
    expect(first.statusCode).toBe(200)
    const firstId = first.json().action.id
    expect(first.json().item.actionIds).toEqual([firstId])
    expect(first.json().item.actionId).toBe(firstId)

    const second = await app.inject({
      method: 'POST', url, headers: editorHeaders(),
      payload: { newAction: { content: '增加告警', scheduleAt: '2026-12-15' } },
    })
    expect(second.statusCode).toBe(200)
    const secondId = second.json().action.id
    expect(second.json().item.actionIds).toEqual([firstId, secondId])
    expect(second.json().item.actionId).toBe(firstId)

    const duplicate = await app.inject({
      method: 'POST', url, headers: editorHeaders(), payload: { actionId: firstId },
    })
    expect(duplicate.statusCode, duplicate.body).toBe(200)
    expect(duplicate.json().item.actionIds).toEqual([firstId, secondId])

    const visit = await app.inject({
      method: 'POST', url: '/api/post-use-actions/visit/action-visit-1',
      headers: editorHeaders(), payload: { actionId: firstId },
    })
    expect(visit.statusCode).toBe(200)
    const visitSecond = await app.inject({
      method: 'POST', url: '/api/post-use-actions/visit/action-visit-1',
      headers: editorHeaders(), payload: { actionId: secondId },
    })
    expect(visitSecond.statusCode).toBe(200)
    expect(visitSecond.json().item.actionIds).toEqual([firstId, secondId])
    expect(visit.json().item).toMatchObject({
      actionIds: [firstId],
      manualEditedFields: expect.arrayContaining(['actionIds']),
      fieldEditMeta: { actionIds: { username: 'action_editor' } },
    })

    const { executeCustomerVisitImport } = await import('../../src/lib/postUseRating/customerVisitImport.js')
    const { storageRepository } = await import('../storageRepository.js')
    await executeCustomerVisitImport({
      adapter: {
        getMeta: async (key) => storageRepository.getMeta(key),
        putMeta: async (key, value) => { storageRepository.putMeta(key, value) },
      },
      rows: [{
        数据月份: '2026-10', 产品名称: '云专线', 客户名称: '举措客户B',
        客户编码: 'ACTION-C2', 回访结果: '重新导入的回访结果',
      }],
      importMonth: '2026-10', libraryRecords: [], updateRecords: async () => {},
    })
    const importedVisit = storageRepository.getMeta('post_use_visit_records_v1').records[0]
    expect(importedVisit.actionIds).toEqual([firstId, secondId])
    expect(importedVisit.fieldEditMeta.actionIds.username).toBe('action_editor')

    const linked = await app.inject({
      method: 'GET', url: `/api/post-use-actions/linked/${firstId}`, headers: viewerHeaders(),
    })
    expect(linked.json().traces.map((item) => item.id)).toContain(traceId)
    expect(linked.json().visits.map((item) => item.id)).toContain('action-visit-1')
    // 2026-11-25 拍板：删除限制放开——被溯源/回访关联的举措也可删（前端二次确认兜底），
    // 删除时联动摘除全部 actionIds 引用（防详情抽屉出现 missing 悬挂）
    const deleteRes = await app.inject({
      method: 'DELETE', url: `/api/actions/${firstId}`, headers: adminHeaders(),
    })
    expect(deleteRes.statusCode).toBe(200)

    const { actionItemRepository } = await import('../actionItemRepository.js')
    expect(actionItemRepository.getActionItem(firstId)).toBeNull()
    const after = await app.inject({
      method: 'GET', url: `/api/post-use-actions/linked/${firstId}`, headers: viewerHeaders(),
    })
    expect(after.json().traces).toHaveLength(0)
    expect(after.json().visits).toHaveLength(0)
    // trace/visit 上的其余举措关联（secondId）不受牵连——反向查证 secondId 的关联方仍在
    const secondLinked = await app.inject({
      method: 'GET', url: `/api/post-use-actions/linked/${secondId}`, headers: viewerHeaders(),
    })
    expect(secondLinked.json().traces.map((item) => item.id)).toContain(traceId)
    expect(secondLinked.json().visits.map((item) => item.id)).toContain('action-visit-1')

    const removed = await app.inject({
      method: 'DELETE', url: `${url}/${firstId}`, headers: editorHeaders(),
    })
    expect(removed.statusCode).toBe(200)
    expect(removed.json().item.actionIds).toEqual([secondId])

    const visitUrl = '/api/post-use-actions/visit/action-visit-1'
    for (const id of [firstId, secondId]) {
      const unlinked = await app.inject({
        method: 'DELETE', url: `${visitUrl}/${id}`, headers: editorHeaders(),
      })
      expect(unlinked.statusCode).toBe(200)
    }
    const cleared = storageRepository.getMeta('post_use_visit_records_v1').records[0]
    expect(cleared.actionIds).toEqual([])
    expect(cleared.actionId).toBe('')
    await executeCustomerVisitImport({
      adapter: {
        getMeta: async (key) => storageRepository.getMeta(key),
        putMeta: async (key, value) => { storageRepository.putMeta(key, value) },
      },
      rows: [{
        数据月份: '2026-10', 产品名称: '云专线', 客户名称: '举措客户B',
        客户编码: 'ACTION-C2', 回访结果: '再次导入的回访结果',
      }],
      importMonth: '2026-10', libraryRecords: [], updateRecords: async () => {},
    })
    const reimported = storageRepository.getMeta('post_use_visit_records_v1').records[0]
    expect(reimported.actionIds).toEqual([])
    expect(reimported.actionId).toBe('')
    expect(reimported.manualEditedFields).toContain('actionIds')
  })

  it('allows read-only viewing but rejects edits by viewers', async () => {
    const url = `/api/post-use-actions/trace/${traceId}`
    const read = await app.inject({ method: 'GET', url, headers: viewerHeaders() })
    expect(read.statusCode).toBe(200)
    expect(read.json().items).toHaveLength(1)
    const write = await app.inject({
      method: 'POST', url, headers: viewerHeaders(), payload: { newAction: { content: '无权限' } },
    })
    expect(write.statusCode).toBe(403)
  })

  it('migrates legacy single links and restores their post-use source', async () => {
    const { actionItemRepository } = await import('../actionItemRepository.js')
    expect(actionItemRepository.getActionItem(legacyActionId)?.source).toBe('post_use')
    const list = await app.inject({
      method: 'GET', url: '/api/actions?sources=post_use', headers: viewerHeaders(),
    })
    expect(list.statusCode).toBe(200)
    expect(list.json().items.map((item) => item.id)).toContain(legacyActionId)
  })

  it('new action stores catalog product key when catalog is loaded (11-18 写入口径)', async () => {
    // 11-18 写入口径修正链路验证：注入 managed 目录 → POST newAction（trace 产品名=云专线）
    // → 路由刷新缓存 + service 解析 → 落库 product_key 应为目录 key dc（旧口径为中文名）。
    // 真实链路证据（04 §2）：走完整路由而非直调 resolve 函数。
    // 注：目录刷新会经 ensureTargetProductsInCatalog 自动补种子产品（dc 必在），
    // 注入是为了让本用例不依赖种子行为；测试库本用例独享，结束不恢复全局目录。
    const { storageRepository } = await import('../storageRepository.js')
    storageRepository.putMeta('product_catalog_managed_v1', {
      version: 1, updatedAt: 't', products: [
        { key: 'dc', name: '云专线', enabled: true, specs: [] },
      ], deletedKeys: [], disabledAnalysisKeys: [],
    })

    const url = `/api/post-use-actions/trace/${traceId}`
    const created = await app.inject({
      method: 'POST', url, headers: editorHeaders(),
      payload: { newAction: { content: '口径修正链路验证举措' } },
    })
    expect(created.statusCode, created.body).toBe(200)
    const createdId = created.json().action.id
    expect(created.json().action.productKey).toBe('dc')
    expect(created.json().action.productName).toBe('云专线')

    // 落库 payload 双通道（productKey/productName）经 repository 读回验证——迁移脚本的同步写口径
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const item = actionItemRepository.getActionItem(createdId)
    expect(item?.productKey).toBe('dc')
    expect(item?.productName).toBe('云专线')

    // 清理：移除该关联与举措行（构造型身份唯一纪律——不残留影响其他用例）
    const removed = await app.inject({
      method: 'DELETE', url: `${url}/${createdId}`, headers: editorHeaders(),
    })
    expect(removed.statusCode).toBe(200)
    const { getDb } = await import('../db.js')
    getDb().prepare('DELETE FROM action_items WHERE id = ?').run(createdId)
  })

  it('new action falls back to raw product name when catalog misses (旧口径兜底)', async () => {
    // 兜底路径：owner 产品名不在目录（自定义产品）→ 原样写入，不阻断业务。
    // 注意：种子目标产品（云专线/dc 等）会在目录刷新时被 ensureTargetProductsInCatalog
    // 自动补回，不能用来构造"不在目录"场景——用真实自定义产品名。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const customTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-CUSTOM-X:自定义神秘产品:2026-10', importMonth: '2026-10',
      productName: '自定义神秘产品', customerName: '兜底客户', customerCode: 'ACTION-CUSTOM-X',
    }])[0]

    const created = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${customTrace.id}`, headers: editorHeaders(),
      payload: { newAction: { content: '兜底口径验证举措' } },
    })
    expect(created.statusCode, created.body).toBe(200)
    expect(created.json().action.productKey).toBe('自定义神秘产品')

    // 清理
    const createdId = created.json().action.id
    await app.inject({
      method: 'DELETE', url: `/api/post-use-actions/trace/${customTrace.id}/${createdId}`,
      headers: editorHeaders(),
    })
    const { getDb } = await import('../db.js')
    getDb().prepare('DELETE FROM action_items WHERE id = ?').run(createdId)
    getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?').run(customTrace.id)
  })

  it('new action carries owner customer feedback as painPointSnapshot (11-27 问题字段带过来)', async () => {
    // 真实链路（04 §2）：trace 带 customerFeedback → POST newAction → 落库 painPointSnapshot。
    // 身份全库唯一（11 规则 §11）：独立 itemKey/产品名，不与前用例共用。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const feedbackTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-PAIN-FB:神秘产品FB:2026-10', importMonth: '2026-10',
      productName: '神秘产品FB', customerName: '反馈客户', customerCode: 'ACTION-PAIN-FB',
      customerFeedback: '7分以下分布：神秘产品FB*1分*1次；反馈原因：功能有缺失（1）',
    }])[0]

    const created = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${feedbackTrace.id}`, headers: editorHeaders(),
      payload: { newAction: { content: '问题快照验证举措' } },
    })
    expect(created.statusCode, created.body).toBe(200)
    const createdId = created.json().action.id
    // 响应与落库 payload 双通道断言（11-18 用例先例）
    expect(created.json().action.painPointSnapshot).toBe(
      '7分以下分布：神秘产品FB*1分*1次；反馈原因：功能有缺失（1）')
    const { actionItemRepository } = await import('../actionItemRepository.js')
    expect(actionItemRepository.getActionItem(createdId)?.painPointSnapshot).toBe(
      '7分以下分布：神秘产品FB*1分*1次；反馈原因：功能有缺失（1）')

    // 空反馈路径：customerFeedback 缺失的 owner → 问题保持空，不造占位文案
    const silentTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-PAIN-SILENT:神秘产品FB:2026-10', importMonth: '2026-10',
      productName: '神秘产品FB', customerName: '沉默客户', customerCode: 'ACTION-PAIN-SILENT',
    }])[0]
    const silent = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${silentTrace.id}`, headers: editorHeaders(),
      payload: { newAction: { content: '空反馈验证举措' } },
    })
    expect(silent.statusCode, silent.body).toBe(200)
    expect(silent.json().action.painPointSnapshot).toBe('')
    const silentId = silent.json().action.id

    // visit 路径：owner 字段名不同（userFeedbackText），显式分支验证
    const { storageRepository } = await import('../storageRepository.js')
    const visitMeta = storageRepository.getMeta('post_use_visit_records_v1')
    storageRepository.putMeta('post_use_visit_records_v1', {
      ...visitMeta,
      records: [...visitMeta.records, {
        id: 'action-visit-pain-fb', importMonth: '2026-10', visitMonth: '2026-10',
        productName: '神秘产品FB', customerName: '回访反馈客户', customerCode: 'ACTION-PAIN-VISIT',
        userFeedbackText: '客户反馈原文：批量导出缺入口',
        actionIds: [], actionId: '', updatedAt: '2026-10-01T00:00:00.000Z',
      }],
    })
    const visitCreated = await app.inject({
      method: 'POST', url: '/api/post-use-actions/visit/action-visit-pain-fb',
      headers: editorHeaders(), payload: { newAction: { content: '回访问题快照验证举措' } },
    })
    expect(visitCreated.statusCode, visitCreated.body).toBe(200)
    expect(visitCreated.json().action.painPointSnapshot).toBe('客户反馈原文：批量导出缺入口')
    const visitCreatedId = visitCreated.json().action.id

    // 清理：移除关联行与举措行（构造型身份唯一纪律）
    const { getDb } = await import('../db.js')
    await app.inject({
      method: 'DELETE', url: `/api/post-use-actions/trace/${feedbackTrace.id}/${createdId}`,
      headers: editorHeaders(),
    })
    await app.inject({
      method: 'DELETE', url: `/api/post-use-actions/trace/${silentTrace.id}/${silentId}`,
      headers: editorHeaders(),
    })
    await app.inject({
      method: 'DELETE', url: `/api/post-use-actions/visit/action-visit-pain-fb/${visitCreatedId}`,
      headers: editorHeaders(),
    })
    for (const id of [createdId, silentId, visitCreatedId]) {
      getDb().prepare('DELETE FROM action_items WHERE id = ?').run(id)
    }
    getDb().prepare('DELETE FROM post_use_jira_items WHERE id IN (?, ?)').run(feedbackTrace.id, silentTrace.id)
    const afterVisitMeta = storageRepository.getMeta('post_use_visit_records_v1')
    storageRepository.putMeta('post_use_visit_records_v1', {
      ...afterVisitMeta,
      records: afterVisitMeta.records.filter((row) => row.id !== 'action-visit-pain-fb'),
    })
  })

  it('newAction.productKey takes precedence over owner product (12-14 C4 · V3 需求 1)', async () => {
    // V3「新增」面板改选产品：newAction.productKey 优先（目录名解析），
    // 缺省回退 owner 产品名（向后兼容）。真实链路：完整路由 POST + 落库读回。
    // 身份全库唯一（11 规则 §11）：独立 itemKey/产品名。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const { storageRepository } = await import('../storageRepository.js')
    // 注入目录（云专线 dc + 自定义 vpc）保证 productKey→name 解析可命中
    storageRepository.putMeta('product_catalog_managed_v1', {
      version: 1, updatedAt: 't', products: [
        { key: 'dc', name: '云专线', enabled: true, specs: [] },
        { key: 'vpc', name: '虚拟私有云', enabled: true, specs: [] },
      ], deletedKeys: [], disabledAnalysisKeys: [],
    })

    const ownerTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-C4-OVERRIDE:云专线:2026-10', importMonth: '2026-10',
      productName: '云专线', customerName: 'C4客户', customerCode: 'ACTION-C4-OVERRIDE',
    }])[0]

    // ① 带 productKey=vpc（≠ owner 云专线）→ 落库 vpc + 目录名「虚拟私有云」
    const created = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${ownerTrace.id}`, headers: editorHeaders(),
      payload: { newAction: { content: 'C4 改选产品验证举措', productKey: 'vpc' } },
    })
    expect(created.statusCode, created.body).toBe(200)
    const createdId = created.json().action.id
    expect(created.json().action.productKey).toBe('vpc')
    expect(created.json().action.productName).toBe('虚拟私有云')
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const item = actionItemRepository.getActionItem(createdId)
    expect(item?.productKey).toBe('vpc')
    expect(item?.productName).toBe('虚拟私有云')

    // ② 不带 productKey → 回退 owner 产品名解析（云专线 → dc，11-18 口径回归）
    const fallback = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${ownerTrace.id}`, headers: editorHeaders(),
      payload: { newAction: { content: 'C4 回退口径验证举措' } },
    })
    expect(fallback.statusCode, fallback.body).toBe(200)
    const fallbackId = fallback.json().action.id
    expect(fallback.json().action.productKey).toBe('dc')
    expect(fallback.json().action.productName).toBe('云专线')

    // 清理（构造型身份唯一纪律）
    for (const actionId of [createdId, fallbackId]) {
      await app.inject({
        method: 'DELETE', url: `/api/post-use-actions/trace/${ownerTrace.id}/${actionId}`,
        headers: editorHeaders(),
      })
    }
    const { getDb } = await import('../db.js')
    for (const actionId of [createdId, fallbackId]) {
      getDb().prepare('DELETE FROM action_items WHERE id = ?').run(actionId)
    }
    getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?').run(ownerTrace.id)
  })

  it('newAction.productKey out of analysis scope → 400 (12-14 C5 服务端并集校验)', async () => {
    // 并集外/目录外 key：防 API 直调绕过前端下拉（正常流程 options 来自并集目录）。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const scopeTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-C5-SCOPE:云专线:2026-10', importMonth: '2026-10',
      productName: '云专线', customerName: 'C5客户', customerCode: 'ACTION-C5-SCOPE',
    }])[0]
    const res = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${scopeTrace.id}`, headers: editorHeaders(),
      payload: { newAction: { content: 'C5 并集外 key 校验举措', productKey: 'bogus_out_of_scope' } },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toContain('不在分析范围')
    // 清理（无库写入，只删 trace 行）
    const { getDb } = await import('../db.js')
    getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?').run(scopeTrace.id)
  })

  it('library link backfills empty painPointSnapshot even when legacy links exist (11-27 fill-if-empty 二次修复)', async () => {
    // 选库路径 fill-if-empty 补齐（二次修复）：存量举措带旧关联（修复前建的，
    // 问题为空）从举措库选它关联新溯源记录时也必须补齐——首版"无任何关联才补"
    // 条件过严，部署库实测永不命中。已有值不覆盖。身份全库唯一。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const { validateActionItemCreate } = await import('../../src/domain/actionItem.js')
    const { actionItemRepository } = await import('../actionItemRepository.js')

    // 存量形态：修复前建的举措，问题为空，且已带旧溯源关联（直接 patch actionIds 模拟）
    const validated = validateActionItemCreate({ content: '选库补齐验证举措', source: 'post_use' })
    if (!validated.ok) throw new Error(validated.error)
    actionItemRepository.putActionItem(validated.item)
    const libraryId = validated.item.id
    const legacyTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-LINK-LEGACY:神秘产品LK:2026-09', importMonth: '2026-09',
      productName: '神秘产品LK', customerName: '旧关联客户', customerCode: 'ACTION-LINK-LEGACY',
      customerFeedback: '反馈原因：旧关联的反馈',
    }])[0]
    postUseJiraRepository.patch(legacyTrace.id, { actionId: libraryId })

    // fill-if-empty：带旧关联的空问题举措关联新溯源 → 从本次 owner 客户反馈补齐
    const traceA = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-LINK-FB-A:神秘产品LK:2026-10', importMonth: '2026-10',
      productName: '神秘产品LK', customerName: '选库客户A', customerCode: 'ACTION-LINK-FB-A',
      customerFeedback: '反馈原因：控制台找不到退订入口（1）',
    }])[0]
    const first = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${traceA.id}`, headers: editorHeaders(),
      payload: { actionId: libraryId },
    })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json().action.painPointSnapshot).toBe('反馈原因：控制台找不到退订入口（1）')
    expect(actionItemRepository.getActionItem(libraryId)?.painPointSnapshot).toBe(
      '反馈原因：控制台找不到退订入口（1）')

    // 二次关联（另一 owner）：问题已有值不覆盖
    const traceB = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-LINK-FB-B:神秘产品LK:2026-10', importMonth: '2026-10',
      productName: '神秘产品LK', customerName: '选库客户B', customerCode: 'ACTION-LINK-FB-B',
      customerFeedback: '反馈原因：另一个不相关的反馈（2）',
    }])[0]
    const second = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${traceB.id}`, headers: editorHeaders(),
      payload: { actionId: libraryId },
    })
    expect(second.statusCode, second.body).toBe(200)
    expect(second.json().action.painPointSnapshot).toBe('反馈原因：控制台找不到退订入口（1）')

    // 清理
    for (const trace of [legacyTrace, traceA, traceB]) {
      await app.inject({
        method: 'DELETE', url: `/api/post-use-actions/trace/${trace.id}/${libraryId}`,
        headers: editorHeaders(),
      })
    }
    const { getDb } = await import('../db.js')
    getDb().prepare('DELETE FROM action_items WHERE id = ?').run(libraryId)
    const ids = [legacyTrace.id, traceA.id, traceB.id]
    getDb().prepare(`DELETE FROM post_use_jira_items WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids)
  })

  it('backfill writeback must not persist derived enrichment fields (11-27 污染守卫)', async () => {
    // 11-27 验证轮发现：getActionItem 返回 enriched 形态（requirementLinkMode/
    // requirementTickets/derivedStatus/derivedWarningLevel），补齐若直接 {...action} 展开
    // 写回会把派生字段持久化进 payload——先例 unlinkTicketsFromActionItems（domain 层
    // 重建对象）无此问题。守卫：补齐后原始 payload 不得新增派生键。身份全库唯一。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const { validateActionItemCreate } = await import('../../src/domain/actionItem.js')
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const { getDb } = await import('../db.js')

    const validated = validateActionItemCreate({
      content: '污染守卫验证举措', source: 'post_use',
      linkedRequirementTicketIds: ['REQ-GUARD-1127'],
    })
    if (!validated.ok) throw new Error(validated.error)
    actionItemRepository.putActionItem(validated.item)
    const guardId = validated.item.id
    const beforeKeys = new Set(Object.keys(JSON.parse(
      getDb().prepare('SELECT payload FROM action_items WHERE id = ?').get(guardId).payload,
    )))

    const guardTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-GUARD-PT:神秘产品PT:2026-10', importMonth: '2026-10',
      productName: '神秘产品PT', customerName: '守卫客户', customerCode: 'ACTION-GUARD-PT',
      customerFeedback: '反馈原因：污染守卫用例反馈（1）',
    }])[0]
    const res = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${guardTrace.id}`, headers: editorHeaders(),
      payload: { actionId: guardId },
    })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json().action.painPointSnapshot).toBe('反馈原因：污染守卫用例反馈（1）')

    const afterPayload = JSON.parse(
      getDb().prepare('SELECT payload FROM action_items WHERE id = ?').get(guardId).payload,
    )
    const polluted = Object.keys(afterPayload).filter(
      (k) => !beforeKeys.has(k)
        && ['requirementLinkMode', 'requirementTickets', 'derivedStatus', 'derivedWarningLevel'].includes(k),
    )
    expect(polluted, `补齐写回污染了 payload: ${polluted.join(',')}`).toEqual([])

    // 清理
    await app.inject({
      method: 'DELETE', url: `/api/post-use-actions/trace/${guardTrace.id}/${guardId}`,
      headers: editorHeaders(),
    })
    getDb().prepare('DELETE FROM action_items WHERE id = ?').run(guardId)
    getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?').run(guardTrace.id)
  })

  it('links ticket-source and completed actions from both trace and visit owners (12-21 放开档位/状态限制)', async () => {
    // 12-21 拍板：回访/溯源「关联已有举措」不再限定 source=post_use，也不再拒绝
    // 已结束（locked）举措——与工单抽屉统一口径。守卫：此前 postUseActionService 两道闸门
    // （请选择用后即评举措 / 该举措已结束）零测试覆盖，回潮即红。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const { validateActionItemCreate } = await import('../../src/domain/actionItem.js')
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const { getDb } = await import('../db.js')

    // ① 投诉/咨询档（ticket）+ 进行中：此前被「请选择用后即评举措」拒写
    const ticketSource = validateActionItemCreate({
      content: '跨档关联验证-投诉档举措', source: 'ticket', scheduleAt: '2027-01-15',
    })
    if (!ticketSource.ok) throw new Error(ticketSource.error)
    actionItemRepository.putActionItem(ticketSource.item)
    // ② 用后即评档 + 已完成（locked）：此前被「该举措已结束」拒写
    const completed = validateActionItemCreate({ content: '跨档关联验证-已完成举措', source: 'post_use' })
    if (!completed.ok) throw new Error(completed.error)
    const { isActionItemLocked } = await import('../../src/domain/actionItemStatusRules.js')
    const completedItem = { ...completed.item, status: 'completed', scheduleAt: '' }
    expect(isActionItemLocked(completedItem.status)).toBe(true)
    actionItemRepository.putActionItem(completedItem)

    const crossTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-XSRC:云专线:2026-11', importMonth: '2026-11',
      productName: '云专线', customerName: '跨档客户', customerCode: 'ACTION-XSRC',
    }])[0]

    // 溯源 owner：两种举措都能关联
    for (const item of [ticketSource.item, completedItem]) {
      const res = await app.inject({
        method: 'POST', url: `/api/post-use-actions/trace/${crossTrace.id}`, headers: editorHeaders(),
        payload: { actionId: item.id },
      })
      expect(res.statusCode, res.body).toBe(200)
    }
    const traceRes = await app.inject({
      method: 'GET', url: `/api/post-use-actions/trace/${crossTrace.id}`, headers: editorHeaders(),
    })
    expect(traceRes.json().items.map((i) => i.id).sort()).toEqual(
      [ticketSource.item.id, completedItem.id].sort(),
    )

    // 回访 owner：同口径（两宿主共用 addPostUseAction，此处锁住 visit 分支不回潮）
    const visitRes = await app.inject({
      method: 'POST', url: '/api/post-use-actions/visit/action-visit-1', headers: editorHeaders(),
      payload: { actionId: ticketSource.item.id },
    })
    expect(visitRes.statusCode, visitRes.body).toBe(200)
    expect(visitRes.json().item.actionIds).toContain(ticketSource.item.id)

    // 清理
    await app.inject({
      method: 'DELETE', url: `/api/post-use-actions/visit/action-visit-1/${ticketSource.item.id}`,
      headers: editorHeaders(),
    })
    getDb().prepare('DELETE FROM action_items WHERE id IN (?, ?)').run(ticketSource.item.id, completedItem.id)
    getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?').run(crossTrace.id)
  })

  it('batch sources endpoint returns cross-source links for the requested ids only (12-21 批量接口)', async () => {
    // 12-21 跨档关联同步：列表页按当前页举措 ID 一次查完回访/溯源关联。守卫：
    // ① 投诉/咨询档举措的回访/溯源关联能被查到（不按举措档位过滤）；
    // ② 未请求的 ID 不返回、无关联的请求 ID 不出现；③ 超过 500 个 ID → 400。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const { validateActionItemCreate } = await import('../../src/domain/actionItem.js')
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const { getDb } = await import('../db.js')

    const linked = validateActionItemCreate({ content: '批量接口-被关联举措', source: 'ticket' })
    if (!linked.ok) throw new Error(linked.error)
    actionItemRepository.putActionItem(linked.item)
    const unlinked = validateActionItemCreate({ content: '批量接口-无关联举措', source: 'ticket' })
    if (!unlinked.ok) throw new Error(unlinked.error)
    actionItemRepository.putActionItem(unlinked.item)

    const batchTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-BATCH:云专线:2026-11', importMonth: '2026-11',
      productName: '云专线', customerName: '批量客户', customerCode: 'ACTION-BATCH',
    }])[0]
    // 一条溯源关联到举措；一条回访关联到同一举措（两种 owner 类型都进批量结果）
    const linkRes = await app.inject({
      method: 'POST', url: `/api/post-use-actions/trace/${batchTrace.id}`, headers: editorHeaders(),
      payload: { actionId: linked.item.id },
    })
    expect(linkRes.statusCode, linkRes.body).toBe(200)
    const visitLinkRes = await app.inject({
      method: 'POST', url: '/api/post-use-actions/visit/action-visit-1', headers: editorHeaders(),
      payload: { actionId: linked.item.id },
    })
    expect(visitLinkRes.statusCode, visitLinkRes.body).toBe(200)

    const res = await app.inject({
      method: 'POST', url: '/api/post-use-actions/linked/batch', headers: editorHeaders(),
      payload: { actionIds: [linked.item.id, unlinked.item.id] },
    })
    expect(res.statusCode, res.body).toBe(200)
    const byActionId = res.json().byActionId
    expect(Object.keys(byActionId)).toEqual([linked.item.id])
    expect(byActionId[linked.item.id].traces.map((t) => t.id)).toEqual([batchTrace.id])
    expect(byActionId[linked.item.id].visits.map((v) => v.id)).toEqual(['action-visit-1'])

    // 空 ID 列表 → 空对象，不报错
    const empty = await app.inject({
      method: 'POST', url: '/api/post-use-actions/linked/batch', headers: editorHeaders(),
      payload: { actionIds: [] },
    })
    expect(empty.statusCode).toBe(200)
    expect(empty.json().byActionId).toEqual({})

    // 超 500 → 400
    const tooMany = await app.inject({
      method: 'POST', url: '/api/post-use-actions/linked/batch', headers: editorHeaders(),
      payload: { actionIds: Array.from({ length: 501 }, (_, i) => `id-${i}`) },
    })
    expect(tooMany.statusCode).toBe(400)

    // 清理
    await app.inject({
      method: 'DELETE', url: `/api/post-use-actions/visit/action-visit-1/${linked.item.id}`,
      headers: editorHeaders(),
    })
    getDb().prepare('DELETE FROM action_items WHERE id IN (?, ?)').run(linked.item.id, unlinked.item.id)
    getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?').run(batchTrace.id)
  })

  it('actions stats byProduct counts post-use links in linked feedback (12-21 汇总图与列表同口径)', async () => {
    // 12-21 跨档关联同步：页头「按产品 × 状态」汇总图的关联反馈数 = 本周期工单数 + 回访/溯源条数，
    // 与列表「关联反馈」列一致。守卫：① 投诉/咨询档举措的 1 溯源 + 1 回访计入所在产品行的
    // linkedFeedbackCounts / linkedFeedbackTotal；② 无关联举措不计；③ 按状态分桶正确。
    const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
    const { validateActionItemCreate } = await import('../../src/domain/actionItem.js')
    const { actionItemRepository } = await import('../actionItemRepository.js')
    const { getDb } = await import('../db.js')

    const linked = validateActionItemCreate({
      content: '汇总图-被关联举措', source: 'ticket', productKey: 'vpc', productName: '虚拟私有云',
    })
    if (!linked.ok) throw new Error(linked.error)
    actionItemRepository.putActionItem(linked.item)
    const plain = validateActionItemCreate({
      content: '汇总图-无关联举措', source: 'ticket', productKey: 'eip', productName: '弹性IP',
    })
    if (!plain.ok) throw new Error(plain.error)
    actionItemRepository.putActionItem(plain.item)

    const statsTrace = postUseJiraRepository.archiveMany([{
      itemKey: 'q:ACTION-STATS:云专线:2026-11', importMonth: '2026-11',
      productName: '云专线', customerName: '汇总图客户', customerCode: 'ACTION-STATS',
    }])[0]
    for (const res of [
      await app.inject({
        method: 'POST', url: `/api/post-use-actions/trace/${statsTrace.id}`, headers: editorHeaders(),
        payload: { actionId: linked.item.id },
      }),
      await app.inject({
        method: 'POST', url: '/api/post-use-actions/visit/action-visit-1', headers: editorHeaders(),
        payload: { actionId: linked.item.id },
      }),
    ]) {
      expect(res.statusCode, res.body).toBe(200)
    }

    const statsRes = await app.inject({
      method: 'GET', url: '/api/actions/stats', headers: editorHeaders(),
    })
    expect(statsRes.statusCode, statsRes.body).toBe(200)
    const rows = statsRes.json().byProduct
    const linkedRow = rows.find((row) => row.productKey === linked.item.productKey)
    const plainRow = rows.find((row) => row.productKey === plain.item.productKey)
    // ① 被关联举措：无工单，关联数 = 2 条回访/溯源，落在该举措状态对应的桶
    expect(linkedRow.linkedFeedbackTotal).toBe(2)
    expect(linkedRow.linkedFeedbackCounts[linked.item.status]).toBe(2)
    expect(
      Object.entries(linkedRow.linkedFeedbackCounts)
        .filter(([status]) => status !== linked.item.status)
        .reduce((sum, [, n]) => sum + n, 0),
    ).toBe(0)
    // ② 无关联举措：0
    expect(plainRow.linkedFeedbackTotal).toBe(0)

    // 清理
    await app.inject({
      method: 'DELETE', url: `/api/post-use-actions/visit/action-visit-1/${linked.item.id}`,
      headers: editorHeaders(),
    })
    getDb().prepare('DELETE FROM action_items WHERE id IN (?, ?)').run(linked.item.id, plain.item.id)
    getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?').run(statsTrace.id)
  })
})
