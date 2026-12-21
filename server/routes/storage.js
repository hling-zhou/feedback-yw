import { hasPermission } from '../../src/domain/auth/permissions.js'
import {
  artifactPutBodySchema,
  backgroundTaskAcquireBodySchema,
  backgroundTaskTouchBodySchema,
  clearImportedDataQuerySchema,
  followUpSatisfactionImportBodySchema,
  insightRebuildBodySchema,
  metaKeyParamsSchema,
  metaPutBodySchema,
  periodPutBodySchema,
  recordIdParamsSchema,
  recordPatchBodySchema,
  recordsBatchBodySchema,
  recordsByIdsBodySchema,
  recordsReplaceBodySchema,
  runPutBodySchema,
  snapshotPutBodySchema,
  tagCandidateIdParamsSchema,
  tagCandidatesPutBodySchema,
} from '../schemas/storageWriteSchemas.js'
import { requireAdmin, requirePermission } from '../middleware.js'
import { bumpDataRevision, bumpRecordsRevision, getDataRevision } from '../dataRevision.js'
import { storageRepository, TICKET_ID_CONFLICT_CODE } from '../storageRepository.js'
import { listRecordChanges } from '../recordChangeLog.js'
import { actionItemRepository } from '../actionItemRepository.js'
import {
  getProductCatalogPublishStatus,
  publishProductCatalogToFiles,
} from '../productCatalogPublish.js'
import { logAuditFromRequest } from '../audit.js'
import { scheduleConfigAutoPublish } from '../autoPublishConfig.js'
import { getTaxonomyPublishStatus, publishTaxonomyToFiles } from '../taxonomyPublish.js'
import { readTaxonomyManagedMetaHydrated } from '../taxonomyMetaHygiene.js'
import { listChangedObjectKeys, listChangedRecordFields } from '../../src/domain/recordAuditDiff.js'
import { loadTeamAppSettings } from '../../src/lib/appSettingsPersist.js'
import { loadManagedTaxonomy } from '../../src/lib/tagLibrary/taxonomyManagedStore.js'
import { loadManagedProductCatalog } from '../../src/storage/productCatalogStore.js'
import { resolveSettingsForLlm } from '../../src/lib/llmClient.js'
import { isPostUseRatingLibraryRecord } from '../../src/domain/postUseRatingImport.js'
import { backgroundTaskTypeLabel } from '../../src/domain/backgroundTaskLock.js'
import {
  enqueueInsightRebuild,
  getInsightRebuildJob,
  listInsightRebuildJobs as listInsightRebuildJobsForPeriod,
} from '../insightRebuildJob.js'
import {
  acquireBackgroundTaskLock,
  getBackgroundTask,
  startBackgroundTaskHeartbeat,
  isTaskCancelled,
  listBackgroundTasks,
  touchBackgroundTaskLock,
  releaseBackgroundTask,
  releaseBackgroundTaskLock,
  getTaskHistory,
  appendTaskHistory,
  buildTaskHistoryMeta,
  setTaskResult,
  listTaskResults,
  clearTaskResult,
  requestBackgroundTaskCancel,
} from '../backgroundTaskLock.js'

const META_AUDIT_ACTIONS = {
  taxonomy_managed: 'storage.taxonomy_update',
  product_catalog_managed_v1: 'storage.product_catalog_update',
  app_settings_shared_v1: 'storage.team_settings_update',
  llm_config_v1: 'storage.llm_config_update',
  api_patrol_mcp_config_v1: 'storage.patrol_mcp_config_update',
  product_order_volumes_v1: 'storage.order_volumes_update',
  wan_tou_targets_v1: 'storage.wan_tou_targets_update',
}

/**
 * @param {string} key
 * @param {unknown} previous
 * @param {unknown} next
 */
function buildMetaAuditDetail(key, previous, next) {
  const detail = { key }
  if (key === 'product_catalog_managed_v1') {
    const products = next && typeof next === 'object' ? next.products : null
    if (Array.isArray(products)) detail.productCount = products.length
  }
  if (key === 'app_settings_shared_v1') {
    detail.fields = listChangedObjectKeys(previous, next)
  }
  if (key === 'llm_config_v1') {
    // 不记录 apiKey 明文，仅记录是否变更、baseUrl、model
    const prev = previous && typeof previous === 'object' ? previous : {}
    const next2 = next && typeof next === 'object' ? next : {}
    detail.baseUrlChanged = (prev.baseUrl || '') !== (next2.baseUrl || '')
    detail.modelChanged = (prev.model || '') !== (next2.model || '')
    detail.reportModelChanged = (prev.reportModel || '') !== (next2.reportModel || '')
    detail.apiKeyChanged = Boolean(next2.apiKey)
  }
  if (key === 'api_patrol_mcp_config_v1') {
    // 不记录 mcpToken 明文，仅记录端点是否变更、token 是否变更
    const prev = previous && typeof previous === 'object' ? previous : {}
    const next2 = next && typeof next === 'object' ? next : {}
    detail.endpointChanged = (prev.mcpEndpoint || '') !== (next2.mcpEndpoint || '')
    detail.tokenChanged = Boolean(next2.mcpToken)
  }
  if (key === 'product_order_volumes_v1' || key === 'wan_tou_targets_v1') {
    if (Array.isArray(next)) detail.count = next.length
  }
  return detail
}

/** @param {import('fastify').FastifyRequest} request */
function assertWritePermission(request, reply, permissions) {
  const user = request.user
  if (!user) {
    reply.code(401).send({ error: '未登录' })
    return false
  }
  const allowed = permissions.some((p) => hasPermission(user.role, p))
  if (!allowed) {
    reply.code(403).send({ error: '无权限执行此操作' })
    return false
  }
  return true
}

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerStorageRoutes(app) {
  app.post('/api/storage/init', { preHandler: requirePermission('view') }, async () => {
    await storageRepository.init()
    return { ok: true, stats: storageRepository.getStats() }
  })

  app.get('/api/storage/stats', { preHandler: requirePermission('view') }, async () => {
    return storageRepository.getStats()
  })

  app.get('/api/storage/revision', { preHandler: requirePermission('view') }, async () => {
    return getDataRevision()
  })

  app.get('/api/storage/background-task', { preHandler: requirePermission('view') }, async (request) => {
    const watched = String(request.query?.watchTaskIds || '')
      .split(',').filter((id) => id.length > 0 && id.length <= 128).slice(0, 20)
    const watchedIds = new Set(watched)
    const results = watchedIds.size
      ? listTaskResults().filter((result) => watchedIds.has(String(result.taskId || '')))
      : []
    const tasks = listBackgroundTasks()
    return { tasks, results, lock: tasks[0] || null }
  })

  app.get('/api/storage/background-task/history', { preHandler: requirePermission('view') }, async () => {
    return { history: getTaskHistory() }
  })

  app.post(
    '/api/storage/background-task/acquire',
    { schema: { body: backgroundTaskAcquireBodySchema } },
    async (request, reply) => {
    const body = /** @type {{
      type: import('../src/domain/backgroundTaskLock.js').BackgroundTaskType
      progress?: string
      meta?: Record<string, unknown>
    }} */ (request.body)
    const type = body.type
    const permissions =
      type === 'import'
        ? ['import']
        : ['retag']
    if (!assertWritePermission(request, reply, permissions)) return
    const user = request.user
    if (!user?.id) {
      reply.code(401).send({ error: '未登录' })
      return
    }
    try {
      const result = acquireBackgroundTaskLock(type, {
        id: user.id,
        username: user.username,
        progress: body.progress,
        meta: body.meta,
      })
      logAuditFromRequest(request, 'storage.background_task_acquire', {
        type,
        lockId: result.lock.id,
        created: result.created,
      })
      return result
    } catch (err) {
      const e = /** @type {Error & { code?: string; lock?: unknown }} */ (err)
      if (e.code === 'BACKGROUND_TASK_CONFLICT') {
        reply.code(409).send({ error: e.message, lock: e.lock })
        return
      }
      throw err
    }
    },
  )

  app.patch(
    '/api/storage/background-task',
    { schema: { body: backgroundTaskTouchBodySchema } },
    async (request, reply) => {
    const body = /** @type {{ progress?: string; meta?: Record<string, unknown> }} */ (
      request.body
    )
    const user = request.user
    if (!user?.id) {
      reply.code(401).send({ error: '未登录' })
      return
    }
    try {
      const lock = touchBackgroundTaskLock(user.id, body)
      return { lock }
    } catch (err) {
      const e = /** @type {Error & { code?: string }} */ (err)
      if (e.code === 'BACKGROUND_TASK_FORBIDDEN') {
        reply.code(403).send({ error: e.message })
        return
      }
      if (e.message === '当前无进行中的后台任务') {
        reply.code(404).send({ error: e.message })
        return
      }
      throw err
    }
    },
  )

  app.delete('/api/storage/background-task', async (request, reply) => {
    const user = request.user
    if (!user?.id) {
      reply.code(401).send({ error: '未登录' })
      return
    }
    try {
      const taskId = request.query?.taskId || request.body?.taskId
      // 客户端阶段任务（用后即评导入等）随释放写历史：释放前拷锁快照，
      // meta.finished（{ status, source, summary?, error? }）由前端收尾时 touch 进锁。
      // 无 finished 的释放（analysis/customer_restore 等既有路径）维持原行为不写历史；
      // 取消路径已有 cancelled 历史，此处锁已不在 → 自然不重复写。
      const finishedTask = taskId ? getBackgroundTask(String(taskId)) : null
      const finishedMeta = /** @type {{ status?: string, source?: string, summary?: Record<string, unknown>, error?: string } | null | undefined} */ (
        finishedTask?.meta?.finished
      )
      const released = releaseBackgroundTaskLock(user.id, { taskId })
      if (!released) {
        reply.code(404).send({ error: '当前无进行中的后台任务' })
        return
      }
      if (finishedTask && finishedMeta?.status) {
        const status = /** @type {'success' | 'failed'} */ (
          finishedMeta.status === 'failed' ? 'failed' : 'success'
        )
        try {
          appendTaskHistory({
            id: finishedTask.id,
            type: finishedTask.type,
            source: finishedMeta.source || backgroundTaskTypeLabel(finishedTask.type),
            startedAt: finishedTask.startedAt,
            endedAt: new Date().toISOString(),
            status,
            summary: finishedMeta.summary,
            error: status === 'failed' ? String(finishedMeta.error || '任务失败') : undefined,
            username: finishedTask.username,
            ...buildTaskHistoryMeta(finishedTask.meta),
          })
        } catch (err) {
          console.warn('[background-task] 写入客户端任务历史失败:', err)
        }
      }
      logAuditFromRequest(request, 'storage.background_task_release', {})
      return { ok: true }
    } catch (err) {
      const e = /** @type {Error & { code?: string }} */ (err)
      if (e.code === 'BACKGROUND_TASK_FORBIDDEN') {
        reply.code(403).send({ error: e.message })
        return
      }
      throw err
    }
  })

  // 读取任务完成结果（前端读后清除，独立于锁）
  app.get('/api/storage/background-task/result', async (request, reply) => {
    if (!request.user?.id) {
      reply.code(401).send({ error: '未登录' })
      return
    }
    return { results: listTaskResults() }
  })

  // 清除任务结果（前端读完结果后调用）
  app.delete('/api/storage/background-task/result', async (request, reply) => {
    if (!request.user?.id) {
      reply.code(401).send({ error: '未登录' })
      return
    }
    const taskId = request.query?.taskId || request.body?.taskId
    clearTaskResult(taskId)
    return { ok: true }
  })

  // 取消进行中的任务（enrich 协作式；前端规则打标立即收尾）
  app.post('/api/storage/background-task/cancel', async (request, reply) => {
    if (!request.user?.id) {
      reply.code(401).send({ error: '未登录' })
      return
    }
    try {
      const taskId = request.body?.taskId
      if (!taskId) {
        reply.code(400).send({ error: '缺少任务 id' })
        return
      }
      const result = requestBackgroundTaskCancel(request.user.id, taskId)
      logAuditFromRequest(request, 'storage.background_task_cancel', {
        finalized: result.finalized,
      })
      return { ok: true, ...result }
    } catch (err) {
      const e = /** @type {Error & { code?: string }} */ (err)
      if (e.code === 'BACKGROUND_TASK_NOT_FOUND') {
        reply.code(404).send({ error: e.message })
        return
      }
      if (e.code === 'BACKGROUND_TASK_FORBIDDEN') {
        reply.code(403).send({ error: e.message })
        return
      }
      throw err
    }
  })

  app.get('/api/storage/periods', { preHandler: requirePermission('view') }, async () => {
    return { periods: storageRepository.listInsightPeriods() }
  })

  app.put('/api/storage/periods', {
    preHandler: requirePermission('view'),
    schema: { body: periodPutBodySchema },
  }, async (request, reply) => {
    const body = /** @type {{ period: import('../src/domain/insightPeriod.js').InsightPeriod }} */ (
      request.body
    )
    if (!body.period?.id) {
      reply.code(400).send({ error: '缺少 period' })
      return
    }
    storageRepository.putInsightPeriod(body.period)
    return { ok: true }
  })

  app.get(
    '/api/storage/periods/:id',
    { preHandler: requirePermission('view') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const period = storageRepository.getInsightPeriod(id)
      if (!period) {
        reply.code(404).send({ error: '周期不存在' })
        return
      }
      return { period }
    },
  )

  app.get('/api/storage/records', { preHandler: requirePermission('view') }, async (request) => {
    const q = /** @type {import('../src/storage/adapter.js').RecordQuery & { fields?: string; dataSourceTypes?: string; generalizationFilter?: string }} */ (request.query || {})
    const fields = q.fields === 'list' ? 'list' : 'full'
    // dataSourceTypes: 逗号分隔的多类型过滤（如 ?dataSourceTypes=complaint_ticket,consultation_ticket）
    const dataSourceTypes = typeof q.dataSourceTypes === 'string' && q.dataSourceTypes.trim()
      ? q.dataSourceTypes.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined
    // G4-1 举一反三三态筛选（linked/suggested/none——白名单校验，非法值忽略）
    const generalizationFilter =
      q.generalizationFilter === 'linked' || q.generalizationFilter === 'suggested' || q.generalizationFilter === 'none'
        ? q.generalizationFilter
        : undefined
    return storageRepository.listRecords({ ...q, dataSourceTypes, fields, generalizationFilter })
  })

  app.get('/api/storage/records/changes', { preHandler: requirePermission('view') }, async (request, reply) => {
    const q = /** @type {{ after?: string; through?: string; limit?: string }} */ (request.query || {})
    const after = Number(q.after)
    const through = Number(q.through)
    const limit = q.limit == null ? 1000 : Number(q.limit)
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(through)
      || through < after || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
      return reply.code(400).send({ error: '无效的记录变更游标或分页大小' })
    }
    return listRecordChanges(after, through, limit)
  })

  app.post('/api/storage/records/by-ids', {
    preHandler: requirePermission('view'),
    schema: { body: recordsByIdsBodySchema },
  }, async (request) => {
    const body = /** @type {{ ids: string[]; fields?: 'list' | 'full' }} */ (request.body)
    return { records: storageRepository.listRecordsByIds(body.ids, body.fields || 'list') }
  })

  // 用后即评「待补全用户旅程」计数：服务端按与 enrichRunner 同口径计算 count + recordIds，
  // 供前端横幅显示，避免前端内存缓存与服务端 DB 状态漂移导致数量不一致。
  app.get(
    '/api/storage/records/post-use-journey/pending-count',
    { preHandler: requirePermission('view') },
    async (request) => {
      const q = /** @type {{ periodId?: string; includeLegacyKeywordJourneys?: string; retryLlmUnknownJourneys?: string }} */ (request.query || {})
      const periodId = typeof q.periodId === 'string' ? q.periodId.trim() : ''
      const includeLegacyKeywordJourneys = q.includeLegacyKeywordJourneys === 'true'
      const retryLlmUnknownJourneys = q.retryLlmUnknownJourneys === 'true'

      // 刷新标签库 + 产品目录（与 enrichRunner 一致），确保 resolvePostUseRatingProduct 用最新目录
      const taxonomyAdapter = {
        getMeta: (key) => storageRepository.getMeta(key),
        putMeta: (key, value) => storageRepository.putMeta(key, value),
      }
      try { await loadManagedTaxonomy(taxonomyAdapter) } catch (err) {
        console.warn('[post-use-journey-count] taxonomy 刷新失败，用缓存:', err)
      }
      try { await loadManagedProductCatalog(taxonomyAdapter) } catch (err) {
        console.warn('[post-use-journey-count] 产品目录刷新失败，用缓存:', err)
      }

      // 读取共享团队设置并 resolve（补 llmServerConfigured 等，供 needsPostUseJourney 的门闸阈值用）
      let settings = {}
      try {
        const teamPartial = await loadTeamAppSettings({
          getMeta: (key) => Promise.resolve(storageRepository.getMeta(key)),
          putMeta: (key, value) => Promise.resolve(storageRepository.putMeta(key, value)),
        })
        settings = await resolveSettingsForLlm(teamPartial)
      } catch (err) {
        console.warn('[post-use-journey-count] settings 加载失败，用默认:', err)
      }

      // 按 period + post_use_rating 取记录（list 投影即可，旅程字段不在裁剪黑名单里）
      const listResult = storageRepository.listRecords({
        insightPeriodId: periodId || undefined,
        dataSourceType: 'post_use_rating',
        fields: 'list',
      })
      const records = listResult.records.filter(isPostUseRatingLibraryRecord)

      const { summarizePostUseJourneyTargets } = await import('../enrichRunner.js')
      const { getCatalogProducts } = await import('../../src/lib/productCatalogLoader.js')
      const { targets, breakdown } = summarizePostUseJourneyTargets(records, settings, {
        includeLegacyKeywordJourneys,
        retryLlmUnknownJourneys,
        catalogProducts: getCatalogProducts(),
      })
      return {
        count: targets.length,
        recordIds: targets.map((r) => r.id).filter(Boolean),
        // 构成明细：auto=自动待补；llmUnknown=模型已判未识别（默认不计入，retry 时计入）；
        // legacy=旧关键词旅程（includeLegacy 时计入）。横幅/弹窗按此拆解展示。
        breakdown: {
          auto: breakdown.auto,
          llmUnknown: breakdown.llmUnknown,
          legacy: breakdown.legacy,
        },
      }
    },
  )


  app.get(
    '/api/storage/records/ticket-ids',
    { preHandler: requirePermission('view') },
    async (request) => {
      const q = /** @type {{ dataSourceType?: string } } */ (request.query || {})
      const dataSourceType = q.dataSourceType?.trim() || 'complaint_ticket'
      return { ticketIds: storageRepository.listTicketIdsBySourceType(dataSourceType) }
    },
  )

  app.post(
    '/api/storage/records/by-ticket-ids',
    { preHandler: requirePermission('view') },
    async (request) => {
      const body = /** @type {{ dataSourceType?: string; ticketIds?: string[] }} */ (request.body || {})
      const dataSourceType = body.dataSourceType?.trim() || 'complaint_ticket'
      const ticketIds = Array.isArray(body.ticketIds) ? body.ticketIds : []
      return {
        records: storageRepository.listRecordsByTicketIds(dataSourceType, ticketIds),
      }
    },
  )

  app.get(
    '/api/storage/records/month-summary',
    { preHandler: requirePermission('view') },
    async (request) => {
      const q = /** @type {{ tenantId?: string } } */ (request.query || {})
      return storageRepository.listImportMonthSummary({ tenantId: q.tenantId })
    },
  )

  app.get(
    '/api/storage/records/post-use-status-trends',
    { preHandler: requirePermission('view') },
    async () => {
      await loadManagedProductCatalog({
        getMeta: (key) => storageRepository.getMeta(key),
        putMeta: (key, value) => storageRepository.putMeta(key, value),
      })
      return storageRepository.listPostUseStatusTrends()
    },
  )

  app.get(
    '/api/storage/records/:id',
    { preHandler: requirePermission('view') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const record = storageRepository.getRecord(id)
      if (!record) {
        reply.code(404).send({ error: '记录不存在' })
        return
      }
      return { record }
    },
  )

  app.put('/api/storage/records', {
    schema: { body: recordsReplaceBodySchema },
  }, async (request, reply) => {
    if (!assertWritePermission(request, reply, ['import', 'editRecord'])) return
    const body = /** @type {{ records: import('../src/domain/records.js').InsightRecord[] }} */ (
      request.body
    )
    try {
      storageRepository.replaceAllRecords(body.records)
    } catch (err) {
      const e = /** @type {Error & { code?: string }} */ (err)
      if (e.code === TICKET_ID_CONFLICT_CODE) {
        reply.code(409).send({ error: e.message, code: TICKET_ID_CONFLICT_CODE })
        return
      }
      throw err
    }
    logAuditFromRequest(request, 'storage.replace_all_records', {
      count: body.records.length,
    })
    return { ok: true, count: body.records.length }
  })
  app.patch(
    '/api/storage/records/:id',
    { schema: { params: recordIdParamsSchema, body: recordPatchBodySchema } },
    async (request, reply) => {
    if (!assertWritePermission(request, reply, ['import', 'editRecord'])) return
    const { id } = /** @type {{ id: string }} */ (request.params)
    const body = /** @type {{
      record?: import('../src/domain/records.js').InsightRecord
      expectedRevision?: number
      forceOverwrite?: boolean
    }} */ (request.body || {})
    if (!body.record?.id || body.record.id !== id) {
      reply.code(400).send({ error: 'record.id 不匹配' })
      return
    }
    const user = request.user
    const existing = storageRepository.getRecord(id)
    try {
      const result = storageRepository.putRecord(body.record, {
        expectedRevision: body.expectedRevision,
        actor: user?.id
          ? { userId: user.id, username: user.username || user.id }
          : null,
      })
      logAuditFromRequest(request, 'storage.record_update', {
        recordId: id,
        ticketId: body.record.ticketId ?? existing?.ticketId ?? null,
        fields: listChangedRecordFields(existing, body.record),
        forceOverwrite: body.forceOverwrite === true,
      })
      return { ok: true, recordRevision: result.recordRevision }
    } catch (err) {
      const e = /** @type {Error & { code?: string; current?: unknown; currentRevision?: number }} */ (
        err
      )
      if (e.code === 'RECORD_CONFLICT') {
        reply.code(409).send({
          error: e.message,
          code: 'RECORD_CONFLICT',
          current: e.current ?? null,
          currentRevision: e.currentRevision ?? 0,
        })
        return
      }
      if (e.code === TICKET_ID_CONFLICT_CODE) {
        reply.code(409).send({ error: e.message, code: TICKET_ID_CONFLICT_CODE })
        return
      }
      throw err
    }
  })

  app.post(
    '/api/storage/follow-up-satisfaction/import',
    { schema: { body: followUpSatisfactionImportBodySchema } },
    async (request, reply) => {
      if (!assertWritePermission(request, reply, ['import'])) return
      const body = /** @type {{
        importMonth: string
        insightPeriodId?: string
        importBatchId?: string
        dryRun?: boolean
        rows: Record<string, string>[]
      }} */ (request.body)

      const { processFollowUpSatisfactionImportRows, summarizeFollowUpImportResult } =
        await import('../../src/lib/followUpSatisfactionImport.js')

      const insightPeriodId = body.insightPeriodId?.trim() || undefined
      const period = insightPeriodId ? storageRepository.getInsightPeriod(insightPeriodId) : null
      const ticketRecords = storageRepository.listTicketRecordsForFollowUpImport()
      const result = processFollowUpSatisfactionImportRows(body.rows, ticketRecords, {
        importMonth: body.importMonth,
        importBatchId: body.importBatchId || `follow-up-${body.importMonth}-${Date.now()}`,
        importedAt: new Date().toISOString(),
        period,
      })
      const summary = summarizeFollowUpImportResult(result)
      const dryRun = body.dryRun === true

      if (!dryRun && result.updatedRecords.length) {
        storageRepository.putRecords(result.updatedRecords, {
          actor: request.user?.id
            ? { userId: request.user.id, username: request.user.username || request.user.id }
            : null,
        })
      }

      if (!dryRun) {
        logAuditFromRequest(request, 'follow_up_satisfaction.import', {
          importMonth: body.importMonth,
          insightPeriodId,
          appliedRowCount: summary.appliedRowCount,
          updatedRecordCount: summary.updatedRecordCount,
          unmatchedCount: summary.unmatched.length,
          skippedNotSuccessful: summary.skippedNotSuccessful,
          skippedInvalidScore: summary.skippedInvalidScore,
          outOfPeriodCount: summary.outOfPeriodCount,
          overwrittenCount: summary.overwrittenCount,
          idempotentUpdateCount: summary.idempotentUpdateCount,
        })
      }

      if (!dryRun && result.updatedRecords.length && insightPeriodId) {
        const { markPeriodSnapshotsStale } = await import(
          '../../src/snapshots/snapshotService.js'
        )
        const { createRepositoryStorageAdapter } = await import(
          '../repositoryStorageAdapter.js'
        )
        await markPeriodSnapshotsStale(createRepositoryStorageAdapter(), insightPeriodId)
      }

      return { ok: true, dryRun, ...summary }
    },
  )

  // M7: 异主体闸门前置到落盘前——在 enrichment 与 addFeedbacks 之间跑
  app.post(
    '/api/storage/records/pre-disk-gate',
    { config: { rawBody: true } },
    async (request, reply) => {
      if (!assertWritePermission(request, reply, ['import', 'editRecord'])) return
      const records = Array.isArray(request.body) ? request.body : request.body?.records || []
      if (!records.length) {
        return { ok: true, records: [], warnings: [], gateReport: null }
      }

      const { execFileSync } = await import('child_process')
      const fs = await import('fs')
      const path = await import('path')
      const os = await import('os')

      const tmpDir = os.tmpdir()
      const inputFile = path.join(tmpDir, `ticket-gate-input-${Date.now()}.json`)
      const distDir = path.resolve(process.cwd(), 'dist')
      if (!fs.existsSync(distDir)) fs.mkdirSync(distDir, { recursive: true })

      // 写临时 JSON
      fs.writeFileSync(inputFile, JSON.stringify(records))

      const NODE = process.env.NODE_BIN || process.execPath
      const SCRIPT_DIR = path.resolve(process.cwd(), 'scripts')
      const loopScript = path.join(SCRIPT_DIR, 'ticket-gate-loop.cjs')

      let gateExitCode = 0
      let gateOutput = ''
      let gateReport = null

      try {
        gateOutput = execFileSync(NODE, [loopScript, '--input', inputFile], {
          encoding: 'utf8',
          env: { ...process.env, GATE_MAX_ATTEMPTS: '3' },
          timeout: 300000,
          maxBuffer: 200 * 1024 * 1024,
        })
        gateExitCode = 0
      } catch (err) {
        gateExitCode = err.status ?? 1
        gateOutput = (err.stdout || '') + (err.stderr || '')
      }

      // 读 gate report
      const reportPath = path.join(distDir, 'ticket-gate-report.json')
      if (fs.existsSync(reportPath)) {
        gateReport = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
      }

      // 读 gated records（Fixer 已修改的）
      const gatedPath = path.join(distDir, 'ticket-records-gated.json')
      let gatedRecords = records
      if (fs.existsSync(gatedPath)) {
        gatedRecords = JSON.parse(fs.readFileSync(gatedPath, 'utf8'))
      }

      // 清理临时文件
      try { fs.unlinkSync(inputFile) } catch {}

      const warnings = []
      if (gateReport) {
        const s = gateReport.summary
        warnings.push(`异主体闸门: OK=${s.ok} WARN=${s.warn} FAIL=${s.fail} (${s.failRate})`)
        if (gateExitCode !== 0) {
          warnings.push(`${gateReport.failures?.length || 0} 条工单标签验证未通过，已标 manual_review`)
        }
      }

      return {
        ok: true,
        records: gatedRecords,
        warnings,
        gateReport,
      }
    },
  )

  // ─── 服务端打标端点（fire-and-forget + backgroundTaskLock 进度推送）──
  app.post(
    '/api/storage/records/enrich',
    {
      bodyLimit: 200 * 1024 * 1024,
      config: { rawBody: true },
    },
    async (request, reply) => {
      const body = /** @type {{
        mode: 'import' | 'bulk_retag' | 'single_retag' | 'post_use_journey' | 'post_use_optimization' | 'sentiment_retag'
        records?: any[]
        recordIds?: string[]
        rows?: any[]
        periodId?: string
        dataSourceType?: string
        dataMonth?: string
        batchMeta?: Record<string, unknown>
        insightPeriod?: { id?: string; startDate?: string; endDate?: string }
        settings?: Record<string, unknown>
        retagOptions?: Record<string, unknown>
      }} */ (request.body)

      const mode = body.mode || 'import'
      const writePermissions =
        mode === 'post_use_journey' || mode === 'post_use_optimization' || mode === 'sentiment_retag' || mode === 'issue_link_auto'
          ? ['retag']
          : ['import', 'editRecord']
      if (!assertWritePermission(request, reply, writePermissions)) return
      const records = Array.isArray(body.records) ? body.records : null
      const recordIds = Array.isArray(body.recordIds) ? body.recordIds : null
      const rows = Array.isArray(body.rows) ? body.rows : null

      // 2026-11-19 优化建议（自动生成）：visit/trace 实体不在 records 表，
      // 由路由按实体存储拉取后传给 runner（runner 内 re-read merge 写回）。
      // 11-23 LLM 问题关联判定批量任务复用同款拉取（两类实体都判——月过滤缺省跑全量）。
      let optimizationEntities = null
      if (mode === 'post_use_optimization' || mode === 'issue_link_auto') {
        const entityType = /** @type {any} */ (body.retagOptions)?.entityType === 'trace' ? 'trace' : 'visit'
        const ids = new Set((recordIds || []).map((id) => String(id || '')))
        const months = String(body.dataMonth || '')
          .split(/[、,，;；|]/)
          .map((m) => m.trim())
          .filter(Boolean)
        // 2026-12-21 用户拍板：优化建议批量生成必须限定范围（id 或月份），两者皆空不再回退全量——
        // 页面入口一律带当前周期月份，无范围只可能是调用方漏传。issue_link_auto 保持缺省全量（既有口径）。
        if (mode === 'post_use_optimization' && !ids.size && !months.length) {
          return reply.code(400).send({ error: '生成优化建议必须限定记录或周期范围' })
        }
        if (entityType === 'trace') {
          const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
          const list = postUseJiraRepository.list({ limit: 0 }).items
          optimizationEntities = (ids.size ? list.filter((item) => ids.has(item.id)) : list)
            .filter((item) => !months.length || String(item.importMonth || '').split('、').some((m) => months.includes(m)))
        } else {
          const { META_KEY_POST_USE_VISITS } = await import('../../src/lib/postUseRating/visitRecords.js')
          const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
          const list = Array.isArray(raw?.records) ? raw.records : []
          optimizationEntities = (ids.size ? list.filter((item) => ids.has(String(item?.id || ''))) : list)
            .filter((item) => !months.length || months.includes(String(item?.importMonth || item?.visitMonth || '')))
        }
        if (!optimizationEntities.length) {
          return reply.send({ ok: true, message: '无记录需要生成优化建议' })
        }
      }

      if (!records?.length && !recordIds?.length && !rows?.length && !optimizationEntities?.length) {
        return reply.send({ ok: true, message: '无记录需要增强' })
      }

      const user = request.user
      const userId = user?.id || 'system'
      const username = user?.username || user?.id || 'system'

      const taskType = mode === 'import' ? 'import' : mode === 'post_use_journey' ? 'post_use_journey' : 'retag'
      const sourceLabel =
        mode === 'import'
          ? '数据导入'
          : mode === 'post_use_journey'
            ? '补全用户旅程'
            : mode === 'post_use_optimization'
              ? '生成优化建议'
              : mode === 'sentiment_retag'
              ? '只重打用户情绪'
              : mode === 'issue_link_auto'
                ? 'LLM 自动判定问题关联'
              : mode === 'single_retag'
                ? '单条重新打标'
                : '批量重新打标'
      const period = body.insightPeriod || {}
      let acquiredLock = null
      try {
        const { lock } = acquireBackgroundTaskLock(taskType, {
          id: userId,
          username,
          progress:
            mode === 'post_use_journey'
              ? '正在补全用户旅程…'
              : mode === 'post_use_optimization'
                ? '正在生成优化建议…'
                : mode === 'sentiment_retag'
                  ? '正在重打用户情绪…'
                  : mode === 'issue_link_auto'
                    ? '正在 LLM 判定问题关联…'
                  : mode === 'import'
                    ? '正在准备分析…'
                    : '正在准备…',
          meta: {
            phase: 'server',
            source: sourceLabel,
            dataMonth: body.dataMonth,
            dataSourceType: body.dataSourceType,
            periodId: body.periodId || period.id,
            periodStart: period.startDate,
            periodEnd: period.endDate,
            scope: body.retagOptions?.scope,
            total: rows?.length || recordIds?.length || records?.length || optimizationEntities?.length,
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
      ;(async () => {
        let terminalResult = null
        try {
          const { runEnrichment } = await import('../enrichRunner.js')
          const result = await runEnrichment({
            mode,
            taskId,
            // post_use_optimization：实体已由路由从各实体存储拉取（visit meta / trace jira 表）
            records: (mode === 'post_use_optimization' || mode === 'issue_link_auto' ? optimizationEntities : records) || undefined,
            recordIds: recordIds || undefined,
            rows: rows || undefined,
            dataSourceType: body.dataSourceType,
            batchMeta: body.batchMeta,
            insightPeriod: body.insightPeriod,
            periodId: body.periodId,
            settings: body.settings || {},
            userId,
            username,
            retagOptions: body.retagOptions || {},
          })

          const isCancelled = Boolean(result.stats?.cancelled) || isTaskCancelled(taskId)
          const isFailed = Boolean(result.stats?.failed) || (!isCancelled && !result.records?.length && result.failures?.length)
          let writeResult = null
          if (!result.persisted && !isCancelled && !isFailed && result.records?.length) {
            try {
              writeResult = storageRepository.putRecords(result.records, {
                actor: { userId, username },
              })
            } catch (err) {
              console.error('[enrich] 写盘失败:', err)
            }
          }
          if (writeResult?.written > 0) bumpRecordsRevision()

          // 导入完成后自动触发留观自动识别（O3，DESIGN §4.3）：
          // 独立后台任务跑同批记录（mode=observation_match），失败不影响导入主结果。
          if (mode === 'import' && !isCancelled && !isFailed && result.records?.length) {
            try {
              const { triggerObservationScanForRecords } = await import('../observationAutoTrigger.js')
              await triggerObservationScanForRecords({
                records: result.records.map((r) => String(r?.id || '')).filter(Boolean),
                userId,
                username,
              })
            } catch (err) {
              console.warn('[enrich] 留观自动识别触发失败（不影响导入）:', err)
            }
          }

          const taskResult = {
            taskId,
            mode,
            total: result.stats?.total ?? result.records?.length ?? 0,
            warnings: result.warnings,
            stats: result.stats,
            failures: result.failures,
            writeResult,
            analysisRun: result.analysisRun,
            dataMonth: body.dataMonth,
            dataSourceType: body.dataSourceType,
            status: isCancelled ? 'cancelled' : isFailed ? 'failed' : 'success',
            error: isFailed ? (result.warnings || []).join('；') || '分析未产生可导入记录' : undefined,
          }
          terminalResult = taskResult
          try {
            appendTaskHistory({
              id: taskId,
              type: taskType,
              source: sourceLabel,
              scope: body.retagOptions?.scope,
              startedAt: acquiredLock?.startedAt || new Date().toISOString(),
              endedAt: new Date().toISOString(),
              status: taskResult.status,
              summary: {
                total: taskResult.total,
                warnings: result.warnings?.length || 0,
                stats: result.stats,
              },
              error: taskResult.error,
              username,
              ...buildTaskHistoryMeta(acquiredLock?.meta),
            })
          } catch (err) {
            console.warn('[enrich] 写入任务历史失败:', err)
          }
          try {
            await logAuditFromRequest(request, mode === 'import' ? 'storage.import_enrich' : 'storage.retag_enrich', {
              mode,
              recordCount: taskResult.total,
              warnings: result.warnings?.length || 0,
              cancelled: isCancelled,
            })
          } catch { /* 审计失败不阻断 */ }
        } catch (err) {
          console.error('[enrich] 打标失败:', err)
          const failResult = {
            taskId,
            mode,
            status: 'failed',
            error: err instanceof Error ? err.message : String(err),
            dataMonth: body.dataMonth,
            dataSourceType: body.dataSourceType,
          }
          terminalResult = failResult
          try {
            appendTaskHistory({
              id: taskId,
              type: taskType,
              source: sourceLabel,
              scope: body.retagOptions?.scope,
              startedAt: acquiredLock?.startedAt || new Date().toISOString(),
              endedAt: new Date().toISOString(),
              status: 'failed',
              error: failResult.error,
              username,
              ...buildTaskHistoryMeta(acquiredLock?.meta),
            })
          } catch { /* 忽略 */ }
        }
        stopHeartbeat()
        try { releaseBackgroundTask(taskId, userId) } catch { /* 任务可能已取消释放 */ }
        // 只有写盘与任务锁释放都结束后，才对前端公布终态。
        if (terminalResult) {
          try { setTaskResult(taskId, terminalResult) } catch { /* 结果写入失败不阻断 */ }
        }
      })()

      return reply.send({ ok: true, taskId, message: '打标已在服务端后台开始' })
    },
  )

  app.post(
    '/api/storage/records/batch',
    { schema: { body: recordsBatchBodySchema } },
    async (request, reply) => {
    if (!assertWritePermission(request, reply, ['import', 'editRecord'])) return
    const body = /** @type {{ records: import('../src/domain/records.js').InsightRecord[] }} */ (
      request.body
    )
    const writeResult = storageRepository.putRecords(body.records, {
      actor: request.user?.id
        ? { userId: request.user.id, username: request.user.username || request.user.id }
        : null,
    })
    const sample = body.records[0]
    logAuditFromRequest(request, 'storage.import_batch', {
      count: writeResult?.written ?? body.records.length,
      skippedTicketConflicts: writeResult?.skippedTicketConflicts ?? 0,
      dataSourceType: sample?.dataSourceType,
      importMonth: sample?.importMonth,
      importBatchId: sample?.importBatchId,
    })
    return {
      ok: true,
      count: writeResult?.written ?? body.records.length,
      skippedTicketConflicts: writeResult?.skippedTicketConflicts ?? 0,
    }
    },
  )

  app.delete('/api/storage/records/:id', {
    schema: { params: recordIdParamsSchema },
  }, async (request, reply) => {
    if (!assertWritePermission(request, reply, ['deleteData'])) return
    const { id } = /** @type {{ id: string }} */ (request.params)
    const record = storageRepository.getRecord(id)
    const actionId = String(record?.actionId ?? '').trim()
    const ticketId = String(record?.ticketId ?? '').trim()
    if (actionId && ticketId) {
      actionItemRepository.unlinkTicketsFromActionItems(
        [{ actionId, ticketId }],
        {
          actor: request.user?.id
            ? { userId: request.user.id, username: request.user.username || request.user.id }
            : null,
        },
      )
    }
    storageRepository.deleteRecord(id)
    logAuditFromRequest(request, 'storage.delete_record', { recordId: id })
    return { ok: true }
  })

  app.delete('/api/storage/imported-data', {
    schema: { querystring: clearImportedDataQuerySchema },
  }, async (request, reply) => {
    if (!assertWritePermission(request, reply, ['deleteData'])) return
    const { parseClearImportedDataOptions, validateClearImportedDataOptions } = await import(
      '../../src/storage/clearImportedData.js'
    )
    const options = parseClearImportedDataOptions(/** @type {Record<string, unknown>} */ (request.query))
    const validationError = validateClearImportedDataOptions(options)
    if (validationError) {
      reply.code(400).send({ error: validationError })
      return
    }
    const cleared = storageRepository.clearImportedData(options)
    logAuditFromRequest(request, 'storage.clear_imported_data', {
      scope: options.all ? 'all' : 'filtered',
      insightPeriodId: options.insightPeriodId || undefined,
      dataSourceType: options.dataSourceType || undefined,
      product: options.product || undefined,
      ...cleared,
    })
    return { ok: true, ...cleared }
  })

  app.get('/api/storage/runs', { preHandler: requirePermission('view') }, async (request) => {
    const q = /** @type {{ insightPeriodId?: string; dataSourceType?: string }} */ (request.query || {})
    if (!q.insightPeriodId) return { runs: [] }
    return {
      runs: storageRepository.listAnalysisRuns(q.insightPeriodId, q.dataSourceType),
    }
  })

  app.get(
    '/api/storage/runs/by-idempotency',
    { preHandler: requirePermission('view') },
    async (request, reply) => {
      const q = /** @type {{ key?: string }} */ (request.query || {})
      const key = q.key?.trim()
      if (!key) {
        reply.code(400).send({ error: '缺少 key 参数' })
        return
      }
      return { run: storageRepository.findRunByIdempotencyKey(key) }
    },
  )

  app.get(
    '/api/storage/runs/:id',
    { preHandler: requirePermission('view') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const run = storageRepository.getAnalysisRun(id)
      if (!run) {
        reply.code(404).send({ error: '运行记录不存在' })
        return
      }
      return { run }
    },
  )

  app.put('/api/storage/runs', {
    schema: { body: runPutBodySchema },
  }, async (request, reply) => {
    if (!assertWritePermission(request, reply, ['import'])) return
    const body = /** @type {{ run: import('../src/domain/analysisRun.js').AnalysisRun }} */ (
      request.body
    )
    if (!body.run?.id) {
      reply.code(400).send({ error: '缺少 run' })
      return
    }
    storageRepository.putAnalysisRun(body.run)
    return { ok: true }
  })

  app.get('/api/storage/artifacts', { preHandler: requirePermission('view') }, async (request) => {
    const q = /** @type {{ runId?: string; debug?: string }} */ (request.query || {})
    if (!q.runId) return { artifacts: [] }
    return {
      artifacts: storageRepository.listArtifactsByRun(q.runId, q.debug === '1' || q.debug === 'true'),
    }
  })

  app.put('/api/storage/artifacts', {
    schema: { body: artifactPutBodySchema },
  }, async (request, reply) => {
    if (!assertWritePermission(request, reply, ['import'])) return
    const body = /** @type {{
      artifact: import('../src/domain/analysisRun.js').RecordArtifact | import('../src/domain/analysisRun.js').RunArtifact
      debug?: boolean
    }} */ (request.body)
    if (!body.artifact?.id) {
      reply.code(400).send({ error: '缺少 artifact' })
      return
    }
    storageRepository.putArtifact(body.artifact, Boolean(body.debug))
    return { ok: true }
  })

  app.get('/api/storage/snapshots', { preHandler: requirePermission('view') }, async (request) => {
    const q = /** @type {{ insightPeriodId?: string }} */ (request.query || {})
    if (!q.insightPeriodId) return { snapshots: [] }
    return { snapshots: storageRepository.listSnapshotsByPeriod(q.insightPeriodId) }
  })

  app.get(
    '/api/storage/snapshots/:id',
    { preHandler: requirePermission('view') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const snapshot = storageRepository.getSnapshot(decodeURIComponent(id))
      if (!snapshot) {
        reply.code(404).send({ error: '快照不存在' })
        return
      }
      return { snapshot }
    },
  )

  app.put('/api/storage/snapshots', {
    schema: { body: snapshotPutBodySchema },
  }, async (request, reply) => {
    if (!assertWritePermission(request, reply, ['import', 'editRecord'])) return
    const body = /** @type {{
      snapshot: import('../src/domain/snapshot.js').InsightSnapshot | import('../src/domain/snapshot.js').OverviewSnapshot
    }} */ (request.body)
    if (!body.snapshot?.id) {
      reply.code(400).send({ error: '缺少 snapshot' })
      return
    }
    storageRepository.putSnapshot(body.snapshot)
    return { ok: true }
  })

  // 产品目录分析开关变化后：服务端一次 SQL 批量失效全部期间用后即评/概述快照，
  // 替代旧版客户端逐期间全量下载 + 整包回传（慢且易失败）
  app.post('/api/storage/snapshots/mark-post-use-stale', async (request, reply) => {
    if (!assertWritePermission(request, reply, ['manageTags'])) return
    const updated = storageRepository.markPostUseDependentSnapshotsStale()
    return { ok: true, updated }
  })

  app.post(
    '/api/storage/insight-rebuild',
    { schema: { body: insightRebuildBodySchema } },
    async (request, reply) => {
    if (!assertWritePermission(request, reply, ['import', 'editRecord'])) return
    const body = /** @type {{ insightPeriodId: string }} */ (request.body)
    const insightPeriodId = body.insightPeriodId.trim()
    try {
      const result = await enqueueInsightRebuild(insightPeriodId, request.user?.username)
      logAuditFromRequest(request, 'storage.insight_rebuild_enqueue', {
        jobId: result.job.id,
        insightPeriodId,
        started: result.started,
      })
      return result
    } catch (err) {
      reply.code(err?.code === 'INSIGHT_REBUILD_BUSY' ? 409 : 400)
        .send({ error: err instanceof Error ? err.message : String(err) })
    }
    },
  )

  app.get('/api/storage/insight-rebuild', { preHandler: requirePermission('view') }, async (request, reply) => {
    const q = /** @type {{ insightPeriodId?: string; limit?: string }} */ (request.query || {})
    const insightPeriodId = q.insightPeriodId?.trim()
    if (!insightPeriodId) {
      reply.code(400).send({ error: '缺少 insightPeriodId' })
      return
    }
    const limit = Math.min(20, Math.max(1, Number(q.limit) || 5))
    return { jobs: listInsightRebuildJobsForPeriod(insightPeriodId, limit) }
  })

  app.get(
    '/api/storage/insight-rebuild/:id',
    { preHandler: requirePermission('view') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const job = getInsightRebuildJob(decodeURIComponent(id))
      if (!job) {
        reply.code(404).send({ error: '重建任务不存在' })
        return
      }
      return { job }
    },
  )

  app.get(
    '/api/storage/meta/:key',
    {
      preHandler: requirePermission('view'),
      schema: { params: metaKeyParamsSchema },
    },
    async (request, reply) => {
      const { key } = /** @type {{ key: string }} */ (request.params)
      const decodedKey = decodeURIComponent(key)
      if (decodedKey === 'taxonomy_managed') {
        return { value: readTaxonomyManagedMetaHydrated() }
      }
      // llm_config_v1 含密钥，禁止经通用 meta GET 读取；请用 GET /api/llm/config（脱敏）
      if (decodedKey === 'llm_config_v1') {
        reply.code(403).send({ error: '大模型配置请通过 GET /api/llm/config 读取' })
        return
      }
      // api_patrol_mcp_config_v1 含 token，禁止经通用 meta GET 读取；请用 GET /api/patrol/admin/mcp-config（脱敏）
      if (decodedKey === 'api_patrol_mcp_config_v1') {
        reply.code(403).send({ error: '产品API日志诊断配置请通过 GET /api/patrol/admin/mcp-config 读取' })
        return
      }
      return { value: storageRepository.getMeta(decodedKey) }
    },
  )

  app.put('/api/storage/meta/:key', {
    schema: { params: metaKeyParamsSchema, body: metaPutBodySchema },
  }, async (request, reply) => {
    const { key } = /** @type {{ key: string }} */ (request.params)
    const decodedKey = decodeURIComponent(key)
    const tagMetaKeys = ['taxonomy_managed', 'taxonomy_overrides', 'tag_library_version', 'product_catalog_managed_v1', 'api_patrol_api_registry_v1', 'api_patrol_root_cause_rules_v1', 'api_patrol_unregistered_apis_v1']
    const perms = []
    if (tagMetaKeys.includes(decodedKey)) perms.push('manageTags')
    else if (decodedKey === 'product_order_volumes_v1' || decodedKey === 'wan_tou_targets_v1') {
      perms.push('editOrderVolumes')
    }
    else if (decodedKey === 'app_settings_shared_v1' || decodedKey === 'recommendation_feedback_v1') {
      perms.push('manageTeamSettings')
      // postUseKeyCustomers 存于此 key，editor 也可编辑重点客户名单
      if (decodedKey === 'app_settings_shared_v1') perms.push('manageTags')
    }
    else if (decodedKey === 'llm_config_v1') {
      perms.push('manageLlmConfig')
    }
    else if (decodedKey === 'post_use_html_reports_v1' || decodedKey === 'post_use_html_reports_v2' || /^post_use_html_report_v2_\d{4}-(?:\d{2}|Q[1-4])$/.test(decodedKey)) {
      perms.push('editRecord')
    }
    else if (decodedKey === 'api_patrol_mcp_config_v1') {
      perms.push('managePatrolMcpConfig')
    } else perms.push('view')
    if (!assertWritePermission(request, reply, perms)) return
    const body = /** @type {{ value?: unknown }} */ (request.body || {})
    const previous = storageRepository.getMeta(decodedKey)
    let nextValue = body.value ?? null
    // llm_config_v1：apiKey 留空表示保留现有密钥；并补 updatedBy
    if (decodedKey === 'llm_config_v1' && nextValue && typeof nextValue === 'object') {
      const incoming = /** @type {Record<string, unknown>} */ (nextValue)
      const prev = previous && typeof previous === 'object'
        ? /** @type {Record<string, unknown>} */ (previous)
        : {}
      if (!incoming.apiKey) {
        incoming.apiKey = prev.apiKey ?? ''
      }
      incoming.updatedBy = request.user?.username || 'unknown'
      incoming.updatedAt = new Date().toISOString()
      nextValue = incoming
    }
    // api_patrol_mcp_config_v1：mcpToken 留空表示保留现有 token；并补 updatedBy（与 llm_config_v1 同构）
    if (decodedKey === 'api_patrol_mcp_config_v1' && nextValue && typeof nextValue === 'object') {
      const incoming = /** @type {Record<string, unknown>} */ (nextValue)
      const prev = previous && typeof previous === 'object'
        ? /** @type {Record<string, unknown>} */ (previous)
        : {}
      if (!incoming.mcpToken) {
        incoming.mcpToken = prev.mcpToken ?? ''
      }
      incoming.updatedBy = request.user?.username || 'unknown'
      incoming.updatedAt = new Date().toISOString()
      nextValue = incoming
    }
    storageRepository.putMeta(decodedKey, nextValue)
    const auditAction = META_AUDIT_ACTIONS[decodedKey]
    if (auditAction) {
      logAuditFromRequest(request, auditAction, buildMetaAuditDetail(decodedKey, previous, nextValue))
    }
    if (decodedKey === 'product_catalog_managed_v1') {
      bumpRecordsRevision()
    } else if (tagMetaKeys.includes(decodedKey)) {
      bumpDataRevision()
    }
    if (decodedKey === 'taxonomy_managed' || decodedKey === 'product_catalog_managed_v1') {
      scheduleConfigAutoPublish(decodedKey, request.user?.username)
    }
    return { ok: true }
  })

  app.get('/api/storage/tag-candidates', { preHandler: requirePermission('view') }, async (request) => {
    const q = /** @type {{ status?: string; tagType?: string }} */ (request.query || {})
    return { candidates: storageRepository.listTagCandidates(q) }
  })

  app.put('/api/storage/tag-candidates', {
    schema: { body: tagCandidatesPutBodySchema },
  }, async (request, reply) => {
    if (!assertWritePermission(request, reply, ['manageTags'])) return
    const body = /** @type {{
      candidate?: import('../src/domain/tagCandidate.js').TagCandidate
      candidates?: import('../src/domain/tagCandidate.js').TagCandidate[]
    }} */ (request.body)
    if (body.candidates?.length) {
      storageRepository.putTagCandidates(body.candidates)
      return { ok: true, count: body.candidates.length }
    }
    if (body.candidate?.id) {
      storageRepository.putTagCandidate(body.candidate)
      return { ok: true }
    }
    reply.code(400).send({ error: '缺少 candidate 或 candidates' })
  })

  app.delete('/api/storage/tag-candidates/:id', {
    schema: { params: tagCandidateIdParamsSchema },
  }, async (request, reply) => {
    if (!assertWritePermission(request, reply, ['manageTags'])) return
    const { id } = /** @type {{ id: string }} */ (request.params)
    storageRepository.deleteTagCandidate(id)
    return { ok: true }
  })

  app.get(
    '/api/storage/taxonomy/publish-status',
    { preHandler: requirePermission('view') },
    async () => getTaxonomyPublishStatus(),
  )

  app.post('/api/storage/taxonomy/publish', async (request, reply) => {
    if (!assertWritePermission(request, reply, ['manageTags'])) return
    const body = /** @type {{ writeJson?: boolean }} */ (request.body || {})
    try {
      const result = publishTaxonomyToFiles({
        writeJson: body.writeJson !== false,
        publishedBy: request.user?.username || 'unknown',
      })
      logAuditFromRequest(request, 'storage.publish_taxonomy', {
        excelPath: result.excelPath,
        jsonFiles: result.jsonFiles?.length,
      })
      return result
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.get(
    '/api/storage/product-catalog/publish-status',
    { preHandler: requirePermission('view') },
    async () => getProductCatalogPublishStatus(),
  )

  app.post('/api/storage/product-catalog/publish', async (request, reply) => {
    if (!assertWritePermission(request, reply, ['manageTags'])) return
    const body = /** @type {{ writeJson?: boolean }} */ (request.body || {})
    try {
      const result = publishProductCatalogToFiles({
        writeJson: body.writeJson !== false,
        publishedBy: request.user?.username || 'unknown',
      })
      logAuditFromRequest(request, 'storage.publish_product_catalog', {
        excelPath: result.excelPath,
        jsonPath: result.jsonPath,
        productCount: result.stats?.products,
      })
      return result
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  })

  app.post(
    '/api/storage/bootstrap-from-local',
    { preHandler: [requirePermission('import'), requireAdmin()] },
    async (request, reply) => {
      const body = /** @type {Parameters<typeof storageRepository.bootstrapFromLocal>[0]} */ (
        request.body || {}
      )
      try {
        const result = storageRepository.bootstrapFromLocal(body)
        logAuditFromRequest(request, 'storage.bootstrap_from_local', result)
        return { ok: true, ...result }
      } catch (err) {
        reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  // ---- 行动建议规则补充流水线 ----

  let pipelineJob = null

  app.post('/api/storage/pipeline/run', { preHandler: requirePermission('manageTeamSettings') }, async (request, reply) => {
    if (pipelineJob && pipelineJob.status === 'running') {
      reply.code(409).send({ error: '流水线正在运行中，请等待完成' })
      return
    }

    const { spawn } = await import('child_process')
    const fs = await import('fs')
    const path = await import('path')

    const body = /** @type {{ batch?: string; products?: string; noApply?: boolean; noGate?: boolean }} */ (request.body || {})
    const SCRIPT_DIR = path.resolve(process.cwd(), 'scripts')
    const scriptPath = path.join(SCRIPT_DIR, 'run-pipeline.sh')

    if (!fs.existsSync(scriptPath)) {
      reply.code(500).send({ error: 'run-pipeline.sh 不存在' })
      return
    }

    const args = [scriptPath]
    if (body.batch) args.push('--batch', body.batch)
    if (body.products) args.push('--products', body.products)
    if (body.noApply) args.push('--no-apply')
    if (body.noGate) args.push('--no-gate')

    const jobId = `pipeline-${Date.now()}`
    const startedAt = new Date().toISOString()
    pipelineJob = { id: jobId, status: 'running', startedAt, triggeredBy: request.user?.username || 'unknown' }

    const child = spawn('bash', args, {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let logTail = ''
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString()
      logTail = (logTail + text).slice(-8000)
    })
    child.stderr.on('data', (chunk) => {
      logTail = (logTail + chunk.toString()).slice(-8000)
    })

    child.on('close', (code) => {
      const finishedAt = new Date().toISOString()
      const summaryPath = path.resolve(process.cwd(), 'dist', 'pipeline-summary.json')
      let summary = null
      try {
        if (fs.existsSync(summaryPath)) {
          summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'))
        }
      } catch {}
      // exit 0 = 全流程通过；exit 2 = 门禁有 FAIL（流水线跑完了，只是门禁拒绝发布）；
      // 其他非零 = 脚本崩溃/Producer 异常
      const status = code === 0 ? 'succeeded' : code === 2 ? 'gate_failed' : 'failed'
      pipelineJob = {
        ...pipelineJob,
        status,
        exitCode: code,
        finishedAt,
        summary,
        logTail,
      }
    })

    child.on('error', (err) => {
      pipelineJob = {
        ...pipelineJob,
        status: 'failed',
        error: err.message,
        finishedAt: new Date().toISOString(),
      }
    })

    logAuditFromRequest(request, 'storage.pipeline_run', {
      jobId, batch: body.batch, products: body.products,
    })

    return { jobId, status: 'running', startedAt }
  })

  app.get('/api/storage/pipeline/status', { preHandler: requirePermission('view') }, async () => {
    return pipelineJob || { status: 'idle' }
  })

  // 下载流水线产物（evidence-rows / gate-report / taxonomy-current / pipeline-summary）
  app.get('/api/storage/pipeline/artifacts/:filename', { preHandler: requirePermission('view') }, async (request, reply) => {
    const fs = await import('fs')
    const path = await import('path')
    const allowed = ['evidence-rows.json', 'gate-report.json', 'taxonomy-current.json', 'pipeline-summary.json']
    const { filename } = request.params
    if (!allowed.includes(filename)) {
      return reply.code(400).send({ error: `不支持的文件名，允许: ${allowed.join(', ')}` })
    }
    const filePath = path.resolve(process.cwd(), 'dist', filename)
    if (!fs.existsSync(filePath)) {
      return reply.code(404).send({ error: `${filename} 不存在，请先运行流水线` })
    }
    return reply.header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${filename}"`)
      .send(fs.createReadStream(filePath))
  })
}
