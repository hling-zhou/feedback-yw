import { requirePermission } from '../middleware.js'
import { hasPermission } from '../../src/domain/auth/permissions.js'
import { pickPostUseJiraEditablePatch } from '../../src/domain/postUseJira.js'
import { validatePostUseJiraImportItems } from '../../src/lib/postUseRating/postUseJiraImport.js'
import { logAuditFromRequest } from '../audit.js'
import {
  postUseCallbackDecisionRepository,
  postUseJiraRepository,
} from '../postUseJiraRepository.js'
import { postUseVisitDispatchRepository } from '../postUseVisitDispatchRepository.js'
import { deleteAttachmentsForOwner } from '../postUseAttachmentRepository.js'
import { loadManagedProductCatalog } from '../../src/storage/productCatalogStore.js'
import { storageRepository } from '../storageRepository.js'
import { buildSourceRecordGroups } from '../../src/lib/postUseRating/sourceRecordDetails.js'

/**
 * 溯源导入前从 DB 刷新服务端产品目录缓存（11-18，refreshProductCatalogForReminder 先例）。
 * importMany 给新举措落库时按目录把行产品名解析成目录 key——不刷新会用旧目录解析错。
 * 刷新失败降级用缓存，不阻塞导入本身。
 * @param {import('fastify').FastifyBaseLogger} [logger]
 */
async function refreshProductCatalogForImport(logger) {
  const adapter = {
    getMeta: (key) => storageRepository.getMeta(key),
    putMeta: (key, value) => storageRepository.putMeta(key, value),
  }
  try {
    await loadManagedProductCatalog(adapter)
  } catch (err) {
    logger?.warn?.(
      `[post-use-jira] 产品目录刷新失败，降级用缓存: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

/** @param {import('fastify').FastifyRequest} request */
function assertEditRecordPermission(request, reply) {
  const user = request.user
  if (!user) {
    reply.code(401).send({ error: '未登录' })
    return false
  }
  if (!hasPermission(user.role, 'editRecord')) {
    reply.code(403).send({ error: '无权限执行此操作' })
    return false
  }
  return true
}

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerPostUseJiraRoutes(app) {
  app.get(
    '/api/post-use-callback-decisions',
    { preHandler: requirePermission('view') },
    async () => ({ items: postUseCallbackDecisionRepository.list() }),
  )

  app.put('/api/post-use-callback-decisions', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const body = /** @type {{ items?: Record<string, unknown>[] }} */ (request.body || {})
    const items = Array.isArray(body.items) ? body.items : []
    const saved = postUseCallbackDecisionRepository.upsertMany(items)
    logAuditFromRequest(request, 'post_use_callback_decisions.replace', {
      count: saved.length,
    })
    return { items: saved }
  })

  // 2026-11-04 需求8：省代表回访"已纳入"标记（导出/发送成功后写入；不可逆、幂等）
  app.get(
    '/api/post-use-visit-dispatch',
    { preHandler: requirePermission('view') },
    async () => ({ items: postUseVisitDispatchRepository.list() }),
  )

  app.post('/api/post-use-visit-dispatch', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const body = /** @type {{ items?: Record<string, unknown>[] }} */ (request.body || {})
    const items = Array.isArray(body.items) ? body.items : []
    if (!items.length) {
      reply.code(400)
      return { error: '请至少提交一条标记记录' }
    }
    const marked = postUseVisitDispatchRepository.markMany(items)
    logAuditFromRequest(request, 'post_use_visit_dispatch.mark', {
      count: marked.length,
    })
    return { items: marked }
  })

  // 2026-12-19 设计 §5.3（批次 E1）：按 id 精确取存档记录的来源原始记录，按来源分组返回展示字段。
  // 只读；不做反查（D24）；recordIds 为空直接返回空分组，不查库。
  app.post('/api/post-use-source-records/resolve', { preHandler: requirePermission('view') }, async (request) => {
    const body = /** @type {{ recordIds?: unknown }} */ (request.body || {})
    const recordIds = Array.isArray(body.recordIds)
      ? body.recordIds.map((id) => String(id ?? '').trim()).filter(Boolean)
      : []
    if (!recordIds.length) return { groups: [] }
    const records = storageRepository.listRecordsByIds(recordIds, 'full')
    return { groups: buildSourceRecordGroups(recordIds, records) }
  })

  app.get('/api/post-use-jira', { preHandler: requirePermission('view') }, async (request) => {
    const q = /** @type {Record<string, string>} */ (request.query || {})
    return postUseJiraRepository.list({
      importMonth: q.importMonth,
      productName: q.productName,
      status: q.status,
      assigneeId: q.assigneeId,
      actionId: q.actionId,
      search: q.search,
      limit: q.limit ? Number(q.limit) : undefined,
      offset: q.offset ? Number(q.offset) : undefined,
    })
  })

  app.post('/api/post-use-jira', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const body = /** @type {{ items?: Record<string, unknown>[] }} */ (request.body || {})
    const items = Array.isArray(body.items) ? body.items : []
    if (!items.length) {
      reply.code(400)
      return { error: '请至少提交一条产品部溯源记录' }
    }
    const saved = postUseJiraRepository.archiveMany(items)
    logAuditFromRequest(request, 'post_use_jira.create', {
      count: saved.length,
    })
    return { items: saved }
  })

  app.post('/api/post-use-jira/import', { bodyLimit: 5 * 1024 * 1024 }, async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const body = /** @type {{ items?: Record<string, unknown>[] }} */ (request.body || {})
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 2000) {
      reply.code(400)
      return { error: '请提交 1 至 2000 条产品部溯源记录' }
    }
    const checked = validatePostUseJiraImportItems(body.items)
    if (checked.errors.length) {
      reply.code(400)
      return { error: '导入表存在无效行', errors: checked.errors }
    }
    // 行校验通过才刷目录（无效请求不白刷）；导入行含新举措时按最新目录解析 productKey。
    await refreshProductCatalogForImport(request.log)
    try {
      const result = postUseJiraRepository.importMany(checked.items, request.user)
      logAuditFromRequest(request, 'post_use_jira.import', result)
      return result
    } catch (error) {
      const reason = String(error?.message || '')
      const userError = /第 \d+ 行|经办人「/.test(reason)
      request.log.error({ error }, 'post_use_jira import failed')
      reply.code(userError ? 400 : 500)
      return { error: userError ? reason : '产品部溯源导入失败，请稍后重试' }
    }
  })

  app.patch('/api/post-use-jira/:id', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const { id } = /** @type {{ id: string }} */ (request.params)
    const body = /** @type {Record<string, unknown>} */ (request.body || {})
    const patch = pickPostUseJiraEditablePatch(body)
    const item = postUseJiraRepository.patch(id, patch, request.user)
    if (!item) {
      reply.code(404)
      return { error: '记录不存在' }
    }
    logAuditFromRequest(request, 'post_use_jira.update', {
      id,
      fields: Object.keys(patch),
    })
    // 11-23 拍板：抽屉保存尾部自动刷新 LLM 关联判定（失败静默；人工判定不覆盖——共享层保护）
    let autoJudged = null
    try {
      const { autoJudgeIssueLinks } = await import('../issueLinkAutoJudge.js')
      autoJudged = await autoJudgeIssueLinks({
        sourceType: 'trace', sourceId: id,
        updatedBy: request.user?.username || '',
      })
    } catch (err) {
      request.log.warn({ err }, 'post-use-jira save auto-judge failed')
    }
    return { item, autoJudged }
  })

  app.delete('/api/post-use-jira/:id', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const { id } = /** @type {{ id: string }} */ (request.params)
    const ok = postUseJiraRepository.delete(id)
    if (!ok) {
      reply.code(404)
      return { error: '记录不存在' }
    }
    let attachmentCleanupError = null
    try {
      deleteAttachmentsForOwner('trace', id)
    } catch (error) {
      attachmentCleanupError = String(error?.message || error)
      request.log.warn({ error, id }, 'post_use_jira attachment cleanup failed')
    }
    logAuditFromRequest(request, 'post_use_jira.delete', { id, attachmentCleanupError })
    return { ok: true, attachmentCleanupError }
  })

  app.post('/api/post-use-jira/batch-delete', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const body = /** @type {{ ids?: string[] }} */ (request.body || {})
    const ids = Array.isArray(body.ids) ? body.ids.map((id) => String(id || '').trim()).filter(Boolean) : []
    if (!ids.length) {
      reply.code(400)
      return { error: '请选择要删除的记录' }
    }
    const existingIds = ids.filter((id) => postUseJiraRepository.getById(id))
    const deleted = postUseJiraRepository.deleteMany(ids)
    let attachmentCleanupError = null
    for (const id of existingIds) {
      try {
        deleteAttachmentsForOwner('trace', id)
      } catch (error) {
        attachmentCleanupError = [attachmentCleanupError, String(error?.message || error)].filter(Boolean).join('；')
        request.log.warn({ error, id }, 'post_use_jira batch attachment cleanup failed')
      }
    }
    logAuditFromRequest(request, 'post_use_jira.batch_delete', { count: deleted, attachmentCleanupError })
    return { deleted, attachmentCleanupError }
  })
}
