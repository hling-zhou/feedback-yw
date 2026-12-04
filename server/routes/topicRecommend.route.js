/**
 * 专题推荐月度生成路由（12-04 拍板：推荐改服务端每月 1 号 0 点自动生成，前端只读缓存）。
 * - GET  /api/topic-recommend/status（view）——调度状态快照（上次生成于/结果）
 * - POST /api/topic-recommend/regenerate（manageTags）——管理员手动触发重算（异步兜底）
 */
import { requirePermission } from '../middleware.js'
import { logAuditFromRequest } from '../audit.js'
import {
  generateTopicRecommendations,
  readRecommendScheduleSnapshot,
} from '../topicRecommendScheduler.js'

/** 进行中的手动触发（进程内去重：同一时刻只允许一个在跑） */
let manualInflight = false

/** 仅测试用：重置进程内 inflight 标志（消除测试间状态泄漏） */
export function resetTopicRecommendManualInflight() {
  manualInflight = false
}

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerTopicRecommendRoutes(app) {
  app.get('/api/topic-recommend/status', { preHandler: requirePermission('view') }, async () => {
    return {
      ...readRecommendScheduleSnapshot(),
      manualInflight,
    }
  })

  app.post('/api/topic-recommend/regenerate', { preHandler: requirePermission('manageTags') }, async (request, reply) => {
    if (manualInflight) {
      return reply.code(409).send({ error: '已有一次生成在进行中，请稍候' })
    }
    manualInflight = true
    // 异步执行：推荐生成含 LLM polish 可能分钟级，接口立即返回，前端轮询 status 呈现
    void Promise.resolve(generateTopicRecommendations({ trigger: 'manual' }))
      .catch(() => {})
      .finally(() => { manualInflight = false })
    logAuditFromRequest(request, 'topic_recommend.manual_regenerate', { result: 'accepted' })
    reply.code(202)
    return { accepted: true, hint: '生成进行中，约数十秒后刷新页面查看' }
  })
}
