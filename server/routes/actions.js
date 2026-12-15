import { hasPermission } from '../../src/domain/auth/permissions.js'
import {
  isActionItemStatus,
  mergeActionItemPatch,
  validateActionItemCreate,
} from '../../src/domain/actionItem.js'
import {
  createActionBodySchema,
  batchCreateActionsBodySchema,
  patchActionBodySchema,
  unlinkTicketsBodySchema,
  actionIdParamsSchema,
} from '../schemas/actionSchemas.js'
import { requireAdmin, requirePermission } from '../middleware.js'
import { logAuditFromRequest } from '../audit.js'
import { actionItemRepository } from '../actionItemRepository.js'
import { ACTION_ITEM_CONFLICT_CODE } from '../../src/domain/actionItemRevision.js'
import { loadManagedProductCatalog } from '../../src/storage/productCatalogStore.js'
import { storageRepository } from '../storageRepository.js'
import { validateProductKeyInAnalysisScope } from '../productScopeGuard.js'
import { removeAllPostUseActionLinks } from '../postUseActionService.js'

/**
 * @param {Record<string, unknown>} body
 */
function stripActionPatchBody(body) {
  const { expectedRevision, ...patch } = body
  return {
    expectedRevision: expectedRevision != null ? Number(expectedRevision) : undefined,
    patch: /** @type {Partial<import('../../src/domain/actionItem.js').ActionItem>} */ (patch),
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
 * 问题压降视图构建前从 DB 刷新服务端产品目录缓存。
 * UI 保存产品只写 DB（applyCatalogProducts 更新的是浏览器进程缓存），服务端进程内
 * 缓存不随之刷新；不刷新会把产品名解析成陈旧目录。与 reminders / enrichRunner
 * 同一口径；刷新失败时降级用缓存，不阻塞视图本身。
 * @param {import('fastify').FastifyBaseLogger} [logger]
 */
async function refreshProductCatalogForProblemView(logger) {
  const adapter = {
    getMeta: (key) => storageRepository.getMeta(key),
    putMeta: (key, value) => storageRepository.putMeta(key, value),
  }
  try {
    await loadManagedProductCatalog(adapter)
  } catch (err) {
    logger?.warn?.(
      `[actions] 产品目录刷新失败，降级用缓存: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerActionRoutes(app) {
  app.get('/api/actions', { preHandler: requirePermission('view') }, async (request) => {
    const raw = /** @type {Record<string, string>} */ (request.query || {})
    /** @type {import('../actionItemRepository.js').ActionItemListQuery} */
    const q = { ...raw }
    if (typeof raw.sources === 'string' && raw.sources.trim()) {
      q.sources = raw.sources
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    }
    return actionItemRepository.listActionItems(q)
  })

  // 问题压降视图：服务端全库聚合（问题签名 + 月度趋势 + 举措前后对比），
  // 不受洞察周期与 listActionItems 500 出口钳制影响。Fastify 静态路由优先于 :id。
  app.get(
    '/api/actions/problem-reduction-view',
    { preHandler: requirePermission('view') },
    async (request) => {
      await refreshProductCatalogForProblemView(request.log)
      return actionItemRepository.buildProblemReductionView()
    },
  )

  app.get('/api/actions/stats', { preHandler: requirePermission('view') }, async (request) => {
    const raw = /** @type {Record<string, string>} */ (request.query || {})
    /** @type {import('../actionItemRepository.js').ActionItemListQuery} */
    const q = { ...raw }
    if (typeof raw.sources === 'string' && raw.sources.trim()) {
      q.sources = raw.sources
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    }
    return {
      counts: actionItemRepository.countActionItemsByStatus(q),
      byProduct: actionItemRepository.aggregateActionItemsByProductStatus(q),
      // 影响产品名范围实存清单（12-15 需求6：复合筛选「影响产品」选项）
      impactedProductNames: actionItemRepository.listImpactedProductNames(q),
    }
  })

  app.get('/api/actions/:id', { preHandler: requirePermission('view') }, async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params)
    const item = actionItemRepository.getActionItem(id)
    if (!item) {
      reply.code(404).send({ error: '举措不存在' })
      return
    }
    return { item }
  })

  app.post('/api/actions', { schema: { body: createActionBodySchema } }, async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return

    const body = /** @type {Partial<import('../../src/domain/actionItem.js').ActionItem>} */ (
      request.body || {}
    )
    // 12-14 C5：建库归属产品须在分析范围并集内（enabled || analysisPostUseRating），
    // 非法 key 400——与巡检/用后即评建库链同判据（productScopeGuard 单源）。
    if (body.productKey) {
      await refreshProductCatalogForProblemView(request.log)
      const scopeError = validateProductKeyInAnalysisScope(String(body.productKey), '产品')
      if (scopeError) return reply.code(400).send({ error: scopeError })
    }
    const validated = validateActionItemCreate(body)
    if (!validated.ok) {
      reply.code(400).send({ error: validated.error })
      return
    }

    actionItemRepository.putActionItem(validated.item, {
      actor: request.user?.id
        ? { userId: request.user.id, username: request.user.username || request.user.id }
        : null,
    })
    logAuditFromRequest(request, 'action.create', { actionId: validated.item.id })
    reply.code(201)
    return { item: actionItemRepository.getActionItem(validated.item.id) }
  })

  app.post(
    '/api/actions/batch',
    { schema: { body: batchCreateActionsBodySchema } },
    async (request, reply) => {
      if (!assertEditRecordPermission(request, reply)) return

      const body = /** @type {{ items: Partial<import('../../src/domain/actionItem.js').ActionItem>[] }} */ (
        request.body || {}
      )
      /** @type {import('../../src/domain/actionItem.js').ActionItem[]} */
      const created = []
      /** @type {{ index: number; error: string }[]} */
      const errors = []

      body.items.forEach((raw, index) => {
        const validated = validateActionItemCreate(raw)
        if (!validated.ok) {
          errors.push({ index, error: validated.error })
          return
        }
        actionItemRepository.putActionItem(validated.item, {
          actor: request.user?.id
            ? { userId: request.user.id, username: request.user.username || request.user.id }
            : null,
        })
        const saved = actionItemRepository.getActionItem(validated.item.id)
        if (saved) created.push(saved)
      })

      if (!created.length) {
        reply.code(400).send({ error: errors[0]?.error || '没有可导入的举措', errors })
        return
      }

      logAuditFromRequest(request, 'action.batch_create', {
        count: created.length,
        failed: errors.length,
      })
      reply.code(201)
      return { items: created, errors }
    },
  )

  app.patch(
    '/api/actions/:id',
    { schema: { params: actionIdParamsSchema, body: patchActionBodySchema } },
    async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return

    const { id } = /** @type {{ id: string }} */ (request.params)
    const existing = actionItemRepository.getActionItem(id)
    if (!existing) {
      reply.code(404).send({ error: '举措不存在' })
      return
    }

    const body = /** @type {Record<string, unknown>} */ (request.body || {})
    const { expectedRevision, patch } = stripActionPatchBody(body)
    if (patch.status != null && !isActionItemStatus(patch.status)) {
      reply.code(400).send({ error: '无效的举措状态' })
      return
    }

    const merged = mergeActionItemPatch(existing, patch)
    if (!merged.ok) {
      reply.code(400).send({ error: merged.error })
      return
    }

    const user = request.user
    try {
      actionItemRepository.putActionItem(merged.item, {
        expectedRevision,
        actor: user?.id
          ? { userId: user.id, username: user.username || user.id }
          : null,
      })
    } catch (err) {
      const e = /** @type {Error & { code?: string; current?: unknown; currentRevision?: number }} */ (
        err
      )
      if (e.code === ACTION_ITEM_CONFLICT_CODE) {
        reply.code(409).send({
          error: e.message,
          code: ACTION_ITEM_CONFLICT_CODE,
          current: e.current ?? null,
          currentRevision: e.currentRevision ?? 0,
        })
        return
      }
      throw err
    }
    logAuditFromRequest(request, 'action.update', { actionId: id, fields: Object.keys(patch) })
    return { item: actionItemRepository.getActionItem(id) }
    },
  )

  app.post(
    '/api/actions/unlink-tickets',
    { schema: { body: unlinkTicketsBodySchema } },
    async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return

    const body = /** @type {{ links: { actionId: string; ticketId: string }[] }} */ (request.body)
    const user = request.user
    const result = actionItemRepository.unlinkTicketsFromActionItems(body.links, {
      actor: user?.id
        ? { userId: user.id, username: user.username || user.id }
        : null,
    })
    logAuditFromRequest(request, 'action.unlink_tickets', { count: result.updated })
    return result
    },
  )

  // 2026-11-25 拍板：删除限制放开——不再按「已关联反馈工单」拦截，全部可删（前端二次确认兜底）。
  // 历史拦截判据 canDeleteActionItem 已移除：linkedDataSources 是来源标签而非反馈关联，
  // 曾造成「关联反馈列为空却提示已关联工单」的误报（TicketDashboardView createAction 无工单路径塞值）。
  app.delete(
    '/api/actions/:id',
    { schema: { params: actionIdParamsSchema }, preHandler: requireAdmin() },
    async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params)
    const existing = actionItemRepository.getActionItem(id)
    if (!existing) {
      reply.code(404).send({ error: '举措不存在' })
      return
    }

    const deleted = actionItemRepository.deleteActionItem(id)
    if (!deleted) {
      reply.code(404).send({ error: '举措不存在' })
      return
    }
    // 生命周期联动（2026-11-25）：摘除溯源/回访记录里指向该举措的 actionIds 引用，
    // 防详情抽屉出现 missing 悬挂。放路由层调用，避免 actionItemRepository 循环依赖。
    const user = request.user
    removeAllPostUseActionLinks(id, {
      id: user?.id || 'system',
      username: user?.username || 'system',
      displayName: user?.displayName,
    })
    logAuditFromRequest(request, 'action.delete', { actionId: id })
    return { ok: true }
  })
}
