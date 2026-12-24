import {
  assertAdminSeedConfig,
  assertCorsConfig,
  assertJwtConfig,
  assertProductionConfig,
  getCorsRegisterOptions,
  resolveCorsOrigins,
  resolveUserInitialPassword,
} from './config.js'
import Fastify from 'fastify'
import cors from '@fastify/cors'
import compress from '@fastify/compress'
import { ROLE_PERMISSIONS } from '../src/domain/auth/permissions.js'
import { getDb, closeDb } from './db.js'
import { registerAuthHooks, requirePermission } from './middleware.js'
import { registerSchemaErrorHandler } from './registerSchemaErrorHandler.js'
import { loginBodySchema, changePasswordBodySchema } from './schemas/authSchemas.js'
import { FASTIFY_SCHEMA_OPTIONS } from './schemas/common.js'
import {
  createUserBodySchema,
  updateUserBodySchema,
  updateUserParamsSchema,
  batchCreateUsersBodySchema,
  resetPasswordsBodySchema,
} from './schemas/userSchemas.js'

assertJwtConfig()
assertCorsConfig()
assertProductionConfig()
import {
  createUser,
  changePasswordWithVerification,
  batchCreateUsers,
  deleteUser,
  listUsers,
  seedAdminUser,
  toPublicUser,
  updateUser,
  resetPasswords,
  invalidateUserSessions,
  findUserById,
  countAdmins,
} from './users.js'
import {
  AccountsServiceRejected,
  AccountsServiceUnavailable,
  reportRoleToAccounts,
} from './accountsService.js'
import { registerLoginRateLimitCleanup } from './loginRateLimit.js'
import { handlePasswordLogin } from './authLogin.js'
import { registerStorageRoutes } from './routes/storage.js'
import { registerSsoInternalRoutes } from './routes/ssoInternal.js'
import { registerActionRoutes } from './routes/actions.js'
import { registerLlmRoutes } from './routes/llm.js'
import { registerKnowledgeBaseRoutes } from './routes/knowledgeBase.js'
import { seedKnowledgeBasesIfEmpty } from './knowledgeBaseSeed.js'
import { registerAuditRoutes } from './routes/audit.js'
import { registerMessageBottleRoutes } from './routes/messageBottles.js'
import { registerTicketReviewRoutes } from './routes/ticketReviews.js'
import { registerObservationRoutes } from './routes/observation.js'
import { registerGeneralizationRoutes } from './routes/generalization.js'
import { registerComplaintCauseReviewRoutes } from './routes/complaintCauseReview.js'
import { registerRequirementTicketProgressRoutes } from './routes/requirementTicketProgress.js'
import { registerApiKeyRoutes } from './routes/apiKeys.js'
import { registerPostUseJiraRoutes } from './routes/postUseJira.js'
import { registerPostUseVisitRoutes } from './routes/postUseVisit.js'
import { registerPostUseOptimizationRoutes } from './routes/postUseOptimization.js'
import { registerPostUseAttachmentRoutes } from './routes/postUseAttachments.js'
import { registerPostUseActionRoutes } from './routes/postUseActions.js'
import { registerPostUseReportRoutes } from './routes/postUseReport.js'
import { registerTicketTodoRoutes } from './routes/ticketTodos.js'
import { registerCuratedTaxonomyRoutes } from './routes/curatedTaxonomy.js'
import { registerUsageRoutes } from './routes/usage.js'
// import { registerAssistantRoutes } from './routes/assistant.js'
import { registerMailRoutes } from './routes/mail.js'
import { registerReminderRoutes } from './routes/reminders.js'
import { registerMcpRoutes } from './routes/mcp.js'
import { registerPatrolPushRoutes } from './routes/patrolPush.js'
import { registerPatrolDailyPackageRoutes } from './routes/patrolDailyPackage.route.js'
import { startPatrolReportScheduler } from './patrolReportScheduler.js'
import { startTopicRecommendScheduler } from './topicRecommendScheduler.js'
import { startTopicReportV2Scheduler } from './topicReportV2Scheduler.js'
import { registerPatrolQueryRoutes } from './routes/patrolQuery.js'
import { registerPatrolEmailIngestionRoutes } from './routes/patrolEmailIngestion.route.js'
import { registerTopicRecommendRoutes } from './routes/topicRecommend.route.js'
import { registerTopicReportV2Routes } from './routes/topicReportV2.route.js'
import { registerDirtyDataRoutes } from './routes/dirtyData.js'
import { startPatrolEmailIngestionScheduler } from './patrolEmailIngestion.js'
import { startDirtyDataEmailScheduler, setDirtyReportTrigger } from './dirtyDataEmailIngestion.js'
import { maybeSendDirtyReportAfterIngestion } from './dirtyDataReportScheduler.js'
import { startInsightRefreshScheduler } from './insightRefreshScheduler.js'
import { initSearchIndex, startSearchIndexBackfill } from './assistantSearchIndex.js'
import { archiveUsageStats } from './usageDb.js'
import { releaseOrphanedServerBackgroundTasks } from './backgroundTaskLock.js'
import { buildHealthReport } from './health.js'
import { logAuditFromRequest, logAudit } from './audit.js'

const PORT = Number(process.env.API_PORT || 3001)
const HOST = process.env.API_HOST || '127.0.0.1'
const API_BODY_LIMIT_BYTES = Number(process.env.API_BODY_LIMIT_BYTES) || 12 * 1024 * 1024

const app = Fastify({
  logger: true,
  bodyLimit: API_BODY_LIMIT_BYTES,
  ...FASTIFY_SCHEMA_OPTIONS,
})

registerSchemaErrorHandler(app)
registerLoginRateLimitCleanup(app)

await app.register(cors, getCorsRegisterOptions())
console.info(`[api] CORS allowed origins: ${resolveCorsOrigins().join(', ')}`)

// 记录 payload 为大文本 JSON，br/gzip 可压缩 5-10 倍，显著降低首屏传输量
await app.register(compress)

registerAuthHooks(app)
registerStorageRoutes(app)
// 统一账号服务 C 的内部接口：账号同步、会话失效、对账、角色清单
registerSsoInternalRoutes(app)
registerActionRoutes(app)
registerLlmRoutes(app)
registerKnowledgeBaseRoutes(app)
registerAuditRoutes(app)
registerMessageBottleRoutes(app)
registerTicketReviewRoutes(app)
registerObservationRoutes(app)
registerGeneralizationRoutes(app)
registerComplaintCauseReviewRoutes(app)
registerRequirementTicketProgressRoutes(app)
registerApiKeyRoutes(app)
registerPostUseJiraRoutes(app)
registerPostUseVisitRoutes(app)
registerPostUseOptimizationRoutes(app)
registerPostUseAttachmentRoutes(app)
registerPostUseActionRoutes(app)
registerPostUseReportRoutes(app)
registerTicketTodoRoutes(app)
registerCuratedTaxonomyRoutes(app)
registerMailRoutes(app)
registerReminderRoutes(app)
registerUsageRoutes(app)
// registerAssistantRoutes(app)
registerMcpRoutes(app)
registerPatrolPushRoutes(app)
registerPatrolDailyPackageRoutes(app)
registerPatrolQueryRoutes(app)
registerPatrolEmailIngestionRoutes(app)
registerTopicRecommendRoutes(app)
registerTopicReportV2Routes(app)
registerDirtyDataRoutes(app)

// 初始化 AI 助手检索索引（FTS5 trigram 或 fallback），并后台幂等补齐存量记录
initSearchIndex()
startSearchIndexBackfill()

// 启动时归档上月运营数据
archiveUsageStats()

app.get('/health', async (_request, reply) => {
  const report = buildHealthReport()
  if (!report.dbOk) {
    reply.code(503)
  }
  return report
})

app.post('/api/auth/login', { schema: { body: loginBodySchema } }, handlePasswordLogin)

app.get('/api/auth/default-password', async () => {
  return { defaultPassword: resolveUserInitialPassword() }
})

app.post(
  '/api/auth/change-password',
  { schema: { body: changePasswordBodySchema } },
  async (request, reply) => {
  const body = /** @type {{ username: string; currentPassword: string; newPassword: string }} */ (
    request.body
  )
  try {
    const { user, wasExpired } = await changePasswordWithVerification({
      username: body.username,
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
    })
    logAudit({
      userId: user.id,
      username: user.username,
      action: 'auth.password_changed',
      detail: { reason: wasExpired ? 'expired_rotation' : 'voluntary' },
    })
    return { ok: true, user }
  } catch (err) {
    reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
  }
  },
)

app.get('/api/auth/me', async (request) => {
  return { user: request.user }
})

app.get('/api/users/assignees', async (request, reply) => {
  if (!request.user?.id) {
    reply.code(401).send({ error: '未登录' })
    return
  }
  return {
    users: listUsers()
      .filter((row) => row.status === 'active')
      .map((row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name || '',
        email: row.email || '',
        team: row.team,
      })),
  }
})

app.post('/api/auth/logout', async (request) => {
  if (request.user?.id) {
    invalidateUserSessions(request.user.id)
    logAuditFromRequest(request, 'auth.logout', { userId: request.user.id })
  }
  return { ok: true }
})

app.get(
  '/api/users',
  { preHandler: requirePermission('manageUsers') },
  async (request, reply) => {
    try {
      return { users: listUsers().map((row) => toPublicUser(row)) }
    } catch (err) {
      request.log.error(err)
      return reply.code(500).send({
        error: err instanceof Error ? err.message : '加载用户列表失败',
      })
    }
  },
)

app.get(
  '/api/users/default-password',
  { preHandler: requirePermission('manageUsers') },
  async () => {
    // 仅管理员可读：用于线下告知新账号本人，以及创建/重置时的默认值回填
    return { defaultPassword: resolveUserInitialPassword() }
  },
)

app.post(
  '/api/users',
  {
    preHandler: requirePermission('manageUsers'),
    schema: { body: createUserBodySchema },
  },
  async (request, reply) => {
    const body = /** @type {{
      username: string
      displayName?: string
      email?: string
      password?: string
      team: string
      role: 'admin' | 'editor' | 'partial_editor' | 'viewer'
    }} */ (request.body)

    try {
      const user = await createUser({
        username: body.username,
        displayName: body.displayName,
        email: body.email,
        password: body.password,
        team: body.team,
        role: body.role,
      })
      reply.code(201)
      logAuditFromRequest(request, 'user.create', {
        userId: user.id,
        username: user.username,
        role: user.role,
      })
      return { user }
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  },
)

app.post(
  '/api/users/batch',
  {
    preHandler: requirePermission('manageUsers'),
    schema: { body: batchCreateUsersBodySchema },
  },
  async (request, reply) => {
    const body = /** @type {{
      users: {
        username: string
        displayName?: string
        email?: string
        password?: string
        team: string
        role: 'admin' | 'editor' | 'partial_editor' | 'viewer'
      }[]
    }} */ (request.body)

    try {
      const result = await batchCreateUsers(body.users)
      for (const user of result.created) {
        logAuditFromRequest(request, 'user.create', {
          userId: user.id,
          username: user.username,
          role: user.role,
          source: 'batch_import',
        })
      }
      for (const user of result.updated || []) {
        logAuditFromRequest(request, 'user.update', {
          userId: user.id,
          username: user.username,
          role: user.role,
          source: 'batch_import',
        })
      }
      const createdCount = result.created.length
      const updatedCount = result.updated?.length ?? 0
      reply.code(createdCount || updatedCount ? 201 : 400)
      return result
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  },
)

app.post(
  '/api/users/reset-passwords',
  {
    preHandler: requirePermission('manageUsers'),
    schema: { body: resetPasswordsBodySchema },
  },
  async (request, reply) => {
    const body = /** @type {{ ids: string[]; password: string }} */ (request.body)

    try {
      const result = await resetPasswords(body.ids, body.password)
      for (const item of result.reset) {
        logAuditFromRequest(request, 'user.reset_password', {
          userId: item.id,
          username: item.username,
        })
      }
      return result
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  },
)

app.patch(
  '/api/users/:id',
  {
    preHandler: requirePermission('manageUsers'),
    schema: { params: updateUserParamsSchema, body: updateUserBodySchema },
  },
  async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params)
    const body = /** @type {{
      displayName?: string
      email?: string
      team?: string
      role?: 'admin' | 'editor' | 'partial_editor' | 'viewer'
      status?: 'active' | 'disabled'
      password?: string
    }} */ (request.body)

    try {
      const target = findUserById(id)
      if (!target) return reply.code(404).send({ error: '用户不存在' })

      // A13：在 A 里改 A 的角色，必须先回传 C 并等它接受，再保存本地。
      // 回传失败则不保存、直接报错，不排队不重试（12-21 拍板）——
      // 若先存本地再回传，一旦 C 拒绝，两边角色就永久不一致且无人察觉。
      let sync = {}
      if (body.role !== undefined && body.role !== target.role) {
        // 唯一管理员的角色只读：前端已隐藏入口，这里再拦一次，
        // 否则会出现「A 改了但 C 永远拒收」的死锁。
        // 用 is_admin 判定而不是比用户名：迁移后 C 的 is_admin 是权威，
        // 且管理员用户名可被 ADMIN_INITIAL_USERNAME 覆盖。
        if (target.role === 'admin' && countAdmins() <= 1) {
          return reply
            .code(403)
            .send({ error: '唯一管理员的角色不能修改' })
        }

        const nextRoleVersion = Number(target.role_version || 0) + 1
        const reported = await reportRoleToAccounts({
          username: target.username,
          roleA: body.role,
          roleVersion: nextRoleVersion,
        })
        sync = {
          roleVersion: Number(reported?.role_version_a ?? nextRoleVersion),
          sessionVersion: Number(reported?.session_version),
        }
      }

      const user = await updateUser(id, body, request.user?.id, sync)
      logAuditFromRequest(request, 'user.update', {
        userId: id,
        fields: Object.keys(body),
        role: body.role,
        status: body.status,
      })
      return { user }
    } catch (err) {
      if (err instanceof AccountsServiceUnavailable) {
        // C 不可达：明确告诉操作者「没保存」，而不是笼统的 400
        return reply.code(503).send({
          error: '暂时无法保存，请稍后重试（统一账号服务不可用）',
          code: 'accounts_unavailable',
        })
      }
      if (err instanceof AccountsServiceRejected) {
        return reply.code(err.status || 409).send({
          error: err.message || '统一账号服务拒绝了这次修改',
          code: err.code,
        })
      }
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  },
)

app.delete(
  '/api/users/:id',
  {
    preHandler: requirePermission('manageUsers'),
    schema: { params: updateUserParamsSchema },
  },
  async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params)
    try {
      deleteUser(id, request.user?.id)
      logAuditFromRequest(request, 'user.delete', { userId: id })
      return { ok: true }
    } catch (err) {
      reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  },
)

app.get('/api/auth/permissions', async (request) => {
  const role = request.user?.role
  return {
    role,
    permissions: role ? ROLE_PERMISSIONS[/** @type {keyof typeof ROLE_PERMISSIONS} */ (role)] || [] : [],
  }
})

getDb()
try {
  const orphaned = releaseOrphanedServerBackgroundTasks()
  if (orphaned.length) {
    console.info(`[backgroundTask] 已清理 ${orphaned.length} 个因重启中断的打标任务`)
  }
} catch (err) {
  console.warn('[backgroundTask] 清理重启中断的打标任务失败:', err)
}
const existingUsers = listUsers()
assertAdminSeedConfig(existingUsers.length > 0)
await seedAdminUser()
if (listUsers().length === 0) {
  throw new Error('[auth] 未能创建初始管理员，请检查 ADMIN_INITIAL_PASSWORD 配置。')
}

await seedKnowledgeBasesIfEmpty()

try {
  await app.listen({ port: PORT, host: HOST })
  console.info(`[api] http://${HOST}:${PORT}`)
  // AI 巡检日报定时器（docs/DESIGN-API巡检.md §8：进程内调度+启动自愈；未启用时每 10 分钟轮询配置）
  startPatrolReportScheduler()
  // Plan B 邮件拉取定时器（docs/DESIGN-API巡检.md §9：每日 09:15；同日报调度模式）
  startPatrolEmailIngestionScheduler()
  // 竞对保障·数据不一致清理邮件拉取定时器（docs/DESIGN-竞对保障数据不一致清理.md §3.3：每日 18:00）
  // 落库成功即发接线（§7.1 00:46 拍板）：报告触发器注入拉取模块——不接线则拉取/导入成功后
  // 提醒邮件永远不触发（12-08 排障实锤：全链其余就绪，仅缺此注入）
  setDirtyReportTrigger(maybeSendDirtyReportAfterIngestion)
  startDirtyDataEmailScheduler()
  // 写盘后自动合并重建，另在北京时间 05:00 扫描遗留待刷新周期。
  startInsightRefreshScheduler()
  // 专题推荐月度生成定时器（12-04 拍板：每月 1 号 0 点服务端生成，前端只读缓存；启动 catch-up 补跑当月缺失）
  startTopicRecommendScheduler()
  // V2 专题报告月度深读定时器（12-05 拍板：③机制章/标题/结论句调度式生成；产物写 report.reportV2）
  startTopicReportV2Scheduler()
} catch (err) {
  app.log.error(err)
  process.exit(1)
}

process.on('SIGINT', () => {
  closeDb()
  process.exit(0)
})
