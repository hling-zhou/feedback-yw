import { requirePermission } from '../middleware.js'
import { observationRepository } from '../observationRepository.js'
import { logAuditFromRequest } from '../audit.js'
import { getCatalogProducts } from '../../src/lib/productCatalogLoader.js'
import { localDateToday } from '../../src/lib/dateTimeDisplay.js'
import {
  observationIssueCreateBodySchema,
  observationIssueIdParamsSchema,
  observationIssuePatchBodySchema,
  observationLinkCreateBodySchema,
  observationLinkParamsSchema,
  observationLinkReviewParamsSchema,
  observationLinkReviewBodySchema,
  observationPromoteBodySchema,
  observationRecordSearchParamsSchema,
  observationScanBodySchema,
} from '../schemas/observationSchemas.js'

/**
 * 留观问题路由 —— docs/DESIGN-20261031-1.md §4.2
 * 权限：查看=view；写=editRecord；scan=import（引擎 O2 落地后接线）。
 * @param {import('fastify').FastifyInstance} app
 */
export function registerObservationRoutes(app) {
  app.get(
    '/api/observation/issues',
    { preHandler: requirePermission('view') },
    async (request) => {
      const q = request.query || {}
      return observationRepository.listIssues({
        page: Number(q.page) || 1,
        pageSize: Number(q.pageSize) || 20,
        productKey: typeof q.productKey === 'string' ? q.productKey : undefined,
        status: typeof q.status === 'string' ? q.status : undefined,
        sourceMix:
          q.sourceMix === 'has_ticket' || q.sourceMix === 'rating_only' ? q.sourceMix : 'all',
        keyword: typeof q.keyword === 'string' ? q.keyword : undefined,
      })
    },
  )

  // 注意：必须注册在 /api/observation/issues/:id 之前，否则 "stats" 会被当作 :id 吞掉
  app.get(
    '/api/observation/issues/stats',
    { preHandler: requirePermission('view') },
    async () => observationRepository.getIssueStats(),
  )

  app.post(
    '/api/observation/issues',
    {
      preHandler: requirePermission('editRecord'),
      schema: { body: observationIssueCreateBodySchema },
    },
    async (request, reply) => {
      const body = /** @type {any} */ (request.body)
      try {
        const issue = observationRepository.putIssue(
          {
            productKey: body.productKey,
            productName: body.productName,
            title: body.title,
            summary: body.summary,
            keywords: body.keywords,
            notes: body.notes,
          },
          {
            firstLink: body.firstLink,
            actor: request.user
              ? { userId: request.user.id, username: request.user.username }
              : undefined,
          },
        )
        logAuditFromRequest(request, 'observation.issue_create', {
          issueId: issue.id,
          title: issue.title,
          withFirstLink: Boolean(body.firstLink?.recordId),
        })
        return { issue }
      } catch (err) {
        return replyValidationError(reply, err)
      }
    },
  )

  app.get(
    '/api/observation/issues/:id',
    { preHandler: requirePermission('view') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const issue = observationRepository.getIssue(id)
      if (!issue) return replyNotFound(reply, '留观问题不存在')
      return { issue, links: observationRepository.listLinksByIssue(id) }
    },
  )

  app.patch(
    '/api/observation/issues/:id',
    {
      preHandler: requirePermission('editRecord'),
      schema: {
        params: observationIssueIdParamsSchema,
        body: observationIssuePatchBodySchema,
      },
    },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const body = /** @type {any} */ (request.body)
      try {
        const issue = observationRepository.updateIssue(id, {
          title: body.title,
          summary: body.summary,
          status: body.status,
          keywords: body.keywords,
          notes: body.notes,
        })
        logAuditFromRequest(request, 'observation.issue_update', {
          issueId: id,
          fields: Object.keys(body),
        })
        return { issue }
      } catch (err) {
        return replyValidationError(reply, err)
      }
    },
  )

  app.delete(
    '/api/observation/issues/:id',
    {
      preHandler: requirePermission('editRecord'),
      schema: { params: observationIssueIdParamsSchema },
    },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      // 已升级的留观问题不支持删除（2026-12-10 需求）：防 promotedFromObservation 悬挂死链
      const issue = observationRepository.getIssue(id)
      if (!issue) {
        reply.code(404)
        return { error: '留观问题不存在' }
      }
      if (issue.status === 'promoted') {
        reply.code(409)
        return { error: '已升级为举措的留观问题不能删除，请先回退后再删除' }
      }
      try {
        const { linksDeleted } = observationRepository.deleteIssue(id)
        logAuditFromRequest(request, 'observation.issue_delete', {
          issueId: id,
          linksDeleted,
        })
        return { ok: true, linksDeleted }
      } catch (err) {
        return replyValidationError(reply, err)
      }
    },
  )

  // 回退升级（2026-12-10 需求，临时功能：回退完线上目标举措后整体下架）：
  // 删除升级产生的整条举措（含其举措内容/排期/需求工单关联），issue 转 watching；
  // 问题标题、关联证据 links 本就在留观问题上、从未被 promote 触碰，天然保留。
  app.post(
    '/api/observation/issues/:id/revert-promotion',
    {
      preHandler: requirePermission('editRecord'),
      schema: { params: observationIssueIdParamsSchema },
    },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const issue = observationRepository.getIssue(id)
      if (!issue) {
        reply.code(404)
        return { error: '留观问题不存在' }
      }
      if (issue.status !== 'promoted') {
        reply.code(409)
        return { error: '该留观问题未升级，无需回退' }
      }
      const { actionItemRepository } = await import('../actionItemRepository.js')
      const promotedTo = issue.payload?.promotedTo
      const actionItemId = promotedTo?.actionItemId || ''
      let actionDeleted = false
      if (actionItemId) {
        // deleteActionItem 内含生命周期联动（2026-11-25）：自动清 promotedTo 引用、
        // 清记录关联、修订乐观锁版本——此处无需手写清理
        actionDeleted = actionItemRepository.deleteActionItem(actionItemId)
      }
      observationRepository.updateIssue(id, { status: 'watching' })
      logAuditFromRequest(request, 'observation.issue_revert', {
        issueId: id,
        actionItemId: actionItemId || '(missing)',
        actionDeleted,
      })
      return { ok: true, actionItemId: actionItemId || null, actionDeleted }
    },
  )

  app.post(
    '/api/observation/issues/:id/links',
    {
      preHandler: requirePermission('editRecord'),
      schema: {
        params: observationIssueIdParamsSchema,
        body: observationLinkCreateBodySchema,
      },
    },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const body = /** @type {any} */ (request.body)
      const { buildObservationLinkFromInput } = await import(
        '../../src/domain/observationIssue.js'
      )
      const { link, errors } = buildObservationLinkFromInput({
        issueId: id,
        recordId: body.recordId,
        recordDataSource: body.recordDataSource,
        ticketId: body.ticketId,
        linkStatus: 'confirmed',
        linkSource: 'manual',
      })
      if (errors.length) {
        reply.code(400)
        return { error: errors.join('；') }
      }
      try {
        const result = observationRepository.putLink(link, {
          actor: request.user
            ? { userId: request.user.id, username: request.user.username }
            : undefined,
          overrideDismissed: body.overrideDismissed === true,
        })
        logAuditFromRequest(request, 'observation.link_attach', {
          issueId: id,
          recordId: body.recordId,
          result: result.action,
          overrideDismissed: body.overrideDismissed === true,
        })
        if (result.action.startsWith('skipped')) {
          reply.code(409)
          return { error: '该记录与此问题已存在关联或已被人工处理', result }
        }
        return { link: result.link }
      } catch (err) {
        return replyValidationError(reply, err)
      }
    },
  )

  app.delete(
    '/api/observation/issues/:id/links/:linkId',
    {
      preHandler: requirePermission('editRecord'),
      schema: { params: observationLinkParamsSchema },
    },
    async (request, reply) => {
      const { linkId } = /** @type {{ id: string, linkId: string }} */ (request.params)
      try {
        const { link } = observationRepository.deleteLink(linkId)
        logAuditFromRequest(request, 'observation.link_detach', {
          issueId: link.issueId,
          recordId: link.recordId,
        })
        return { ok: true }
      } catch (err) {
        return replyValidationError(reply, err)
      }
    },
  )

  app.get(
    '/api/observation/matches/pending-count',
    { preHandler: requirePermission('view') },
    async () => observationRepository.pendingCount(),
  )

  app.get(
    '/api/observation/matches',
    { preHandler: requirePermission('view') },
    async (request) => {
      const q = request.query || {}
      return observationRepository.listPendingSuggestions({
        page: Number(q.page) || 1,
        pageSize: Number(q.pageSize) || 20,
        confidence: typeof q.confidence === 'string' ? q.confidence : undefined,
        productKey: typeof q.productKey === 'string' ? q.productKey : undefined,
      })
    },
  )

  app.post(
    '/api/observation/matches/:linkId/review',
    {
      preHandler: requirePermission('editRecord'),
      schema: {
        params: observationLinkReviewParamsSchema,
        body: observationLinkReviewBodySchema,
      },
    },
    async (request, reply) => {
      const { linkId } = /** @type {{ linkId: string }} */ (request.params)
      const body = /** @type {any} */ (request.body)
      try {
        const result = observationRepository.reviewSuggestion(linkId, body.action, {
          newIssue: body.newIssue,
          actor: request.user
            ? { userId: request.user.id, username: request.user.username }
            : undefined,
        })
        logAuditFromRequest(request, 'observation.match_review', {
          linkId,
          action: body.action,
          newIssueId: body.action === 'new_issue' ? result.issue?.id : undefined,
        })
        return result
      } catch (err) {
        return replyValidationError(reply, err)
      }
    },
  )

  app.get(
    '/api/observation/records/search',
    {
      preHandler: requirePermission('view'),
      schema: { querystring: observationRecordSearchParamsSchema },
    },
    async (request) => {
      const q = /** @type {any} */ (request.query)
      return {
        records: observationRepository.searchRecordsForAttach({
          query: q.query,
          productKey: q.productKey,
          limit: q.limit,
        }),
      }
    },
  )

  app.get(
    '/api/observation/records/:recordId/links',
    { preHandler: requirePermission('view') },
    async (request) => {
      const { recordId } = /** @type {{ recordId: string }} */ (request.params)
      return { links: observationRepository.listLinksByRecord(recordId) }
    },
  )

  app.post(
    '/api/observation/issues/:id/promote',
    {
      preHandler: requirePermission('editRecord'),
      schema: {
        params: observationIssueIdParamsSchema,
        body: observationPromoteBodySchema,
      },
    },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const body = /** @type {{ content?: string, detail?: string, status?: string, scheduleAt?: string, linkedRequirementTicketIds?: string[], productKey?: string }} */ (
        request.body || {}
      )
      const { observationRepository } = await import('../observationRepository.js')
      const { getDb } = await import('../db.js')
      const { actionItemRepository } = await import('../actionItemRepository.js')
      const { validateActionItemCreate } = await import('../../src/domain/actionItem.js')
      const { randomId } = await import('../../src/lib/randomId.js')
      const issue = observationRepository.getIssue(id)
      if (!issue) {
        reply.code(404)
        return { error: '留观问题不存在' }
      }
      if (issue.status !== 'watching') {
        reply.code(409)
        return { error: '该留观问题已升级或已关闭，不能重复升级' }
      }
      // 12-15 D2（需求3）：升级可选产品——显式传 productKey 时校验并集（enabled ||
      // analysisPostUseRating，productScopeGuard 单源三链同判据），非法 key 400；
      // 缺省回退 issue.productKey（存量兼容，不校验——issue 产品可能是历史形态如大写 key）。
      const { refreshProductCatalogForWrite, validateProductKeyInAnalysisScope } = await import(
        '../productScopeGuard.js'
      )
      const promoteProductKeyRaw = String(body.productKey || '').trim()
      if (promoteProductKeyRaw) {
        await refreshProductCatalogForWrite(request.log)
        const scopeError = validateProductKeyInAnalysisScope(promoteProductKeyRaw)
        if (scopeError) {
          reply.code(400)
          return { error: scopeError }
        }
      }
      const confirmed = observationRepository.listLinksByIssue(id).filter((l) => l.linkStatus === 'confirmed')
      /** @type {string[]} */
      const linkedTicketIds = []
      /** @type {string[]} */
      const linkedDataSources = []
      for (const link of confirmed) {
        if (link.ticketId) linkedTicketIds.push(link.ticketId)
        if (link.recordDataSource) linkedDataSources.push(link.recordDataSource)
      }
      const now = new Date().toISOString()
      const actionItemId = randomId()
      // 「首次提出」= 升级为举措当天的本地日期（2026-12-19 拍板），与 issue 的首次出现（数据月份）无关。
      const firstProposedAt = localDateToday()
      // 关联需求工单强制走「自动同步」模式：状态锁定待评估、排期清空（与新建举措一致）
      const hasRequirementLinks = Array.isArray(body.linkedRequirementTicketIds)
        && body.linkedRequirementTicketIds.length > 0
      // 字段映射（2026-12-10 拍板）：问题标题 → 问题列（painPointSnapshot）；
      // 举措内容（必填）由表单填写 → content；详情不预填、可留空。
      // 12-15 D2：改选产品时 productKey 用传入值 + 目录名解析（缺省回退 issue 原产品）。
      const promoteProductKey = promoteProductKeyRaw || String(issue.productKey || '')
      const promoteProductName = promoteProductKeyRaw
        ? (getCatalogProducts().find((p) => p.key === promoteProductKeyRaw)?.name?.trim()
            || promoteProductKeyRaw)
        : String(issue.productName || '')
      const validated = validateActionItemCreate({
        id: actionItemId,
        content: body.content,
        detail: body.detail ?? '',
        status: hasRequirementLinks ? 'pending_evaluation' : body.status ?? 'pending_evaluation',
        scheduleAt: hasRequirementLinks ? '' : body.scheduleAt ?? '',
        linkedRequirementTicketIds: body.linkedRequirementTicketIds ?? [],
        firstProposedAt,
        source: 'observation',
        productKey: promoteProductKey,
        productName: promoteProductName,
      })
      if (!validated.ok) {
        reply.code(400)
        return { error: validated.error }
      }
      const { putActionItem } = actionItemRepository
      putActionItem(
        {
          ...validated.item,
          painPointSnapshot: issue.title,
          linkedTicketIds,
          linkedDataSources,
          evidenceRecordIds: confirmed.map((l) => l.recordId),
          promotedFromObservation: { issueId: issue.id, promotedAt: now },
          createdAt: now,
        },
        {
          actor: request.user?.id
            ? { userId: request.user.id, username: request.user.username || request.user.id }
            : null,
        },
      )
      // issue → promoted（links 保留：证据与审计不灭）
      observationRepository.updateIssue(id, {
        status: 'promoted',
      })
      // json_set 直接传字符串参数会把 promotedTo 存成 JSON 字符串而非对象
      // （2026-11-25 生产实证），必须用 json() 包装修复写入形态
      getDb()
        .prepare(`UPDATE observation_issues SET payload = json_set(payload, '$.promotedTo', json(?)) WHERE id = ?`)
        .run(
          JSON.stringify({ actionItemId, promotedAt: now, promotedBy: request.user?.username || '' }),
          id,
        )
      logAuditFromRequest(request, 'observation.issue_promote', {
        issueId: id,
        actionItemId,
        evidenceCount: confirmed.length,
        // 12-15 D2：升级选产品审计——最终落库产品 key（显式改选或回退原产品）
        productKey: promoteProductKey,
      })
      return { ok: true, actionItemId }
    },
  )

  app.post(
    '/api/observation/scan',
    {
      preHandler: requirePermission('import'),
      schema: { body: observationScanBodySchema },
    },
    async (request, reply) => {
      const body = /** @type {{ importMonth?: string, recordIds?: string[] }} */ (request.body)
      const user = request.user
      const userId = user?.id || 'system'
      const username = user?.username || user?.id || 'system'

      const { acquireBackgroundTaskLock, startBackgroundTaskHeartbeat, isTaskCancelled } = await import(
        '../backgroundTaskLock.js'
      )
      let acquiredLock = null
      try {
        const { lock } = acquireBackgroundTaskLock('retag', {
          id: userId,
          username,
          progress: '正在准备留观自动识别…',
          meta: {
            phase: 'server',
            source: '留观自动识别',
            importMonth: body.importMonth,
            total: body.recordIds?.length,
          },
        })
        acquiredLock = lock
      } catch (err) {
        const e = /** @type {Error & { code?: string }} */ (err)
        if (e.code === 'BACKGROUND_TASK_CONFLICT') {
          return reply.code(409).send({ error: e.message, code: e.code })
        }
        throw err
      }
      const taskId = acquiredLock.id
      const stopHeartbeat = startBackgroundTaskHeartbeat(taskId)
      logAuditFromRequest(request, 'observation.scan_start', {
        taskId,
        importMonth: body.importMonth,
        recordCount: body.recordIds?.length,
      })

      ;(async () => {
        const { appendTaskHistory, buildTaskHistoryMeta, releaseBackgroundTask } = await import(
          '../backgroundTaskLock.js'
        )
        const writeHistory = (/** @type {'success' | 'failed' | 'cancelled'} */ status, extra = {}) => {
          try {
            appendTaskHistory({
              id: taskId,
              type: 'retag',
              source: '留观自动识别',
              startedAt: acquiredLock?.startedAt || new Date().toISOString(),
              endedAt: new Date().toISOString(),
              status,
              username,
              ...buildTaskHistoryMeta({
                dataMonth: body.importMonth,
                ...buildTaskHistoryMeta(acquiredLock?.meta),
              }),
              ...extra,
            })
          } catch (err) {
            console.warn('[observation scan] 写入任务历史失败:', err)
          }
        }
        try {
          const { runEnrichment } = await import('../enrichRunner.js')
          const result = await runEnrichment({
            mode: 'observation_match',
            taskId,
            records: [],
            recordIds: body.recordIds || [],
            settings: {},
            userId,
            username,
            retagOptions: { importMonth: body.importMonth || '' },
          })
          const stats = result.stats || {}
          // 结果写独立 meta key（对齐行动建议 result 双写模式）
          const { storageRepository: repo } = await import('../storageRepository.js')
          repo.putMeta('observation_scan_last_result', {
            taskId,
            finishedAt: new Date().toISOString(),
            stats,
            warnings: result.warnings || [],
            cancelled: stats.cancelled === true,
          })
          writeHistory(
            stats.cancelled === true ? 'cancelled' : 'success',
            { summary: { total: stats.total ?? body.recordIds?.length ?? 0, stats } },
          )
        } catch (err) {
          console.error('[observation scan] 执行失败:', err)
          const { storageRepository: repo } = await import('../storageRepository.js')
          repo.putMeta('observation_scan_last_result', {
            taskId,
            finishedAt: new Date().toISOString(),
            error: err instanceof Error ? err.message : String(err),
          })
          writeHistory('failed', { error: err instanceof Error ? err.message : String(err) })
        } finally {
          stopHeartbeat?.()
          try { releaseBackgroundTask(taskId, userId) } catch { /* 任务可能已被取消释放 */ }
        }
        void isTaskCancelled
      })()

      return { ok: true, taskId, message: '留观自动识别已在后台启动' }
    },
  )
}

/** @param {import('fastify').FastifyReply} reply @param {unknown} err */
function replyValidationError(reply, err) {
  const e = /** @type {Error & { code?: string }} */ (err)
  if (e.code === 'OBSERVATION_ISSUE_NOT_FOUND' || e.code === 'OBSERVATION_LINK_NOT_FOUND') {
    reply.code(404)
    return { error: e.message }
  }
  if (e.code === 'OBSERVATION_VALIDATION') {
    reply.code(400)
    return { error: e.message }
  }
  if (e.code === 'OBSERVATION_LINK_CONFLICT') {
    reply.code(409)
    return { error: e.message }
  }
  throw err
}

/** @param {import('fastify').FastifyReply} reply @param {string} message */
function replyNotFound(reply, message) {
  reply.code(404)
  return { error: message }
}
