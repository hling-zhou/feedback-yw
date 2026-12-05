/**
 * V2 专题报告深读路由（12-05 拍板：③章深读调度式生成后的手动兜底入口）。
 * - GET  /api/topic-report-v2/status（view）——深读调度状态快照（上次深读于/结果）
 * - POST /api/topic-report-v2/regenerate（manageTags）——管理员手动触发深读（异步兜底）
 *
 * 先例：topicRecommend.route.js（12-04）——进程内 inflight 去重 + 202 异步接受 +
 * 审计落库。前置场景：时序缺口修复上线后，当月 state 已记「已跑」（幂等挡住
 * catch-up），存量报告 cause.llm 仍为 null——需要手动入口立即补深读，不必等下月。
 */
import { requirePermission } from '../middleware.js'
import { logAuditFromRequest } from '../audit.js'
import {
  generateTopicReportV2Batch,
  readReportV2ScheduleSnapshot,
} from '../topicReportV2Scheduler.js'

/** 进行中的手动触发（进程内去重：同一时刻只允许一个在跑） */
let manualInflight = false

/** 仅测试用：重置进程内 inflight 标志（消除测试间状态泄漏） */
export function resetTopicReportV2ManualInflight() {
  manualInflight = false
}

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerTopicReportV2Routes(app) {
  app.get('/api/topic-report-v2/status', { preHandler: requirePermission('view') }, async () => {
    return {
      ...readReportV2ScheduleSnapshot(),
      manualInflight,
    }
  })

  app.post('/api/topic-report-v2/regenerate', { preHandler: requirePermission('manageTags') }, async (request, reply) => {
    if (manualInflight) {
      return reply.code(409).send({ error: '已有一次深读在进行中，请稍候' })
    }
    manualInflight = true
    // 异步执行：深读含规则层全量重算 + LLM 逐报告调用，分钟级——接口立即返回
    void Promise.resolve(generateTopicReportV2Batch({ trigger: 'manual' }))
      .catch(() => {})
      .finally(() => { manualInflight = false })
    logAuditFromRequest(request, 'topic_report_v2.manual_regenerate', { result: 'accepted' })
    reply.code(202)
    return { accepted: true, hint: '深读进行中，约数十秒后刷新报告页查看' }
  })
}
