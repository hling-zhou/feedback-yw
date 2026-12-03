import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// db.js 在模块顶层即计算 DB 路径，任何依赖 DB 的模块必须在赋值之后再动态引入，
// 否则会落回 server/data/auth.db 真库
process.env.AUTH_DATABASE_PATH = `/tmp/fi-rem-recipients-${process.pid}.db`
fs.rmSync(process.env.AUTH_DATABASE_PATH, { force: true })

const { registerReminderRoutes } = await import('./reminders.js')
const { storageRepository } = await import('../storageRepository.js')
const { getDb, closeDb } = await import('../db.js')
const Fastify = (await import('fastify')).default

const PM1_EMAIL = 'pm01@example-corp.cn'
const PM2_EMAIL = 'pm02@example-corp.cn'
const CATALOG_META_KEY = 'product_catalog_managed_v1'

function putCatalogWithPm(username, email) {
  storageRepository.putMeta(CATALOG_META_KEY, {
    version: 1,
    updatedAt: new Date().toISOString(),
    products: [
      {
        key: 'eip',
        name: '弹性公网IP',
        enabled: true,
        taxonomyKey: 'eip',
        acceptParentName: true,
        specs: [],
        owners: {
          productManager: [
            {
              userId: `u-${username}`,
              username,
              displayName: `负责人${username}`,
              email,
            },
          ],
        },
      },
      {
        key: 'vpc',
        name: '虚拟私有云',
        enabled: true,
        taxonomyKey: 'vpc',
        acceptParentName: true,
        specs: [],
        owners: {
          productManager: [
            {
              userId: `u-${username}`,
              username,
              displayName: `负责人${username}`,
              email,
            },
          ],
        },
      },
    ],
    deletedKeys: [],
    disabledAnalysisKeys: [],
  })
}

function insertUser(id, username, email) {
  getDb()
    .prepare(
      `INSERT INTO users (id, username, password_hash, team, role, status, created_at, updated_at, display_name, email)
       VALUES (?, ?, 'x', '产品', 'viewer', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?, ?)`,
    )
    .run(id, username, `负责人${username}`, email)
}

function insertComplaintRecord() {
  storageRepository.putRecords([
    {
      id: 'rec-reminder-eip-1',
      ticketId: 'T-REM-1',
      dataSourceType: 'complaint_ticket',
      importMonth: '2026-07',
      productKey: 'eip',
      productName: '弹性公网IP',
      customerName: '某某公司',
      problemSummary: '提醒邮件收件人回归测试',
      handlingText: '处理中',
      tagStatus: 'manual_review',
    },
  ])
}

// 真实数据形态：records 仅存 productKey（如 vpc），productName 为空。
// 提醒邮件/预览展示名必须是产品目录中文名，不得回退英文 key。
function insertKeyOnlyComplaintRecord() {
  storageRepository.putRecords([
    {
      id: 'rec-reminder-vpc-1',
      ticketId: 'T-REM-VPC-1',
      dataSourceType: 'complaint_ticket',
      importMonth: '2026-07',
      productKey: 'vpc',
      productName: '',
      customerName: '某某公司',
      problemSummary: '产品名中文显示回归测试',
      handlingText: '处理中',
      tagStatus: 'manual_review',
    },
  ])
}

// 真实数据形态二：record 无 productKey，中文名在 product 字段（productName 是
// 用后即评字段，投诉/咨询恒为空）。须通过「产品名→key」反查归组到真实产品，
// 否则落 unknown 假组、丢失 owners/收件人解析。
function insertNameOnlyComplaintRecord() {
  storageRepository.putRecords([
    {
      id: 'rec-reminder-name-only-1',
      ticketId: 'T-REM-NAME-1',
      dataSourceType: 'complaint_ticket',
      importMonth: '2026-07',
      productKey: '',
      product: '虚拟私有云',
      productName: '',
      customerName: '某某公司',
      problemSummary: '无键名映射回归测试',
      handlingText: '处理中',
      tagStatus: 'manual_review',
    },
  ])
}

// 真实数据形态三：孤儿决策——needInternalTrace=true 但 jira 表无对应 item
//（真库 2026-10 存在此形态，导致预览出现「未标注产品」空键组）。
// 产品名须从 itemKey 第2段恢复并归组到真实产品。
function insertOrphanTraceDecision() {
  getDb()
    .prepare(
      `INSERT INTO post_use_callback_decisions (item_key, payload)
       VALUES (?, ?)`,
    )
    .run(
      'q:ORPHAN-REMINDER:虚拟私有云:2026-07',
      JSON.stringify({
        itemKey: 'q:ORPHAN-REMINDER:虚拟私有云:2026-07',
        sourceType: 'questionnaire',
        needCustomerVisit: false,
        needInternalTrace: true,
        updatedAt: '2026-11-08T00:00:00.000Z',
      }),
    )
}

// 真实数据形态四：c: 孤儿决策（投诉回访类，itemKey 无产品段）——
// 空键组展示名须为「未知产品」，不得出现「未标注产品」。
function insertOrphanVisitDecision() {
  getDb()
    .prepare(
      `INSERT INTO post_use_callback_decisions (item_key, payload)
       VALUES (?, ?)`,
    )
    .run(
      'c:ORPHAN-VISIT-TEST',
      JSON.stringify({
        itemKey: 'c:ORPHAN-VISIT-TEST',
        sourceType: 'callback_non_ten',
        needCustomerVisit: true,
        needInternalTrace: false,
        updatedAt: '2026-11-08T00:00:00.000Z',
      }),
    )
}

// 待讨论工单（11-25 三态单向标记）真实形态种子：
// - T-REM-DIS-1：tagStatus 正常 + 角色字段全填 + discussionStatus=pending —— 双计口径验证核心：
//   不在投诉待处理池（needsReview=false），但必须在待讨论池。
// - T-REM-DIS-2：manual_review + pending —— 两池并存（投诉池 +1，待讨论池 +1）。
// - T-REM-DIS-3：done —— 已闭环，任何池都不进。
const DISCUSSION_ROLE_FIELDS_FILLED = {
  productGroupOptimization: '已优化',
  designerOptimization: '已优化',
  rootCauseReview: '已复核',
  complaintCauseL1Review: '已复核',
  complaintCauseL2Review: '已复核',
  complaintCauseL3Review: '已复核',
}

function insertDiscussionStatusRecords() {
  storageRepository.putRecords([
    {
      id: 'rec-rem-disc-1',
      ticketId: 'T-REM-DIS-1',
      dataSourceType: 'complaint_ticket',
      importMonth: '2026-07',
      productKey: 'eip',
      productName: '',
      product: '弹性公网IP',
      customerName: '讨论公司A',
      problemSummary: '正常打标但被标记待讨论',
      handlingText: '已处理',
      tagStatus: 'analyzed',
      ...DISCUSSION_ROLE_FIELDS_FILLED,
      discussionStatus: 'pending',
    },
    {
      id: 'rec-rem-disc-2',
      ticketId: 'T-REM-DIS-2',
      dataSourceType: 'complaint_ticket',
      importMonth: '2026-07',
      productKey: 'eip',
      productName: '',
      product: '弹性公网IP',
      customerName: '讨论公司B',
      problemSummary: '待处理且待讨论双计',
      handlingText: '处理中',
      tagStatus: 'manual_review',
      discussionStatus: 'pending',
    },
    {
      id: 'rec-rem-disc-3',
      ticketId: 'T-REM-DIS-3',
      dataSourceType: 'consultation_ticket',
      importMonth: '2026-07',
      productKey: 'eip',
      productName: '',
      product: '弹性公网IP',
      customerName: '讨论公司C',
      problemSummary: '已讨论不进池',
      handlingText: '已答复',
      tagStatus: 'analyzed',
      discussionStatus: 'done',
    },
  ])
}

async function buildApp() {
  const app = Fastify()
  app.decorateRequest('user', null)
  app.decorateRequest('apiKey', null)
  app.addHook('onRequest', async (request) => {
    request.user = { id: 'u-admin', username: 'admin', role: 'admin' }
  })
  registerReminderRoutes(app)
  await app.ready()
  return app
}

let app

beforeAll(async () => {
  insertUser('u-pm01', 'pm01', PM1_EMAIL)
  insertUser('u-pm02', 'pm02', PM2_EMAIL)
  insertComplaintRecord()
  insertKeyOnlyComplaintRecord()
  insertNameOnlyComplaintRecord()
  insertOrphanTraceDecision()
  insertOrphanVisitDecision()
  insertDiscussionStatusRecords()
  putCatalogWithPm('pm01', PM1_EMAIL)
  app = await buildApp()
})

afterAll(async () => {
  await app.close()
  closeDb()
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${process.env.AUTH_DATABASE_PATH}${suffix}`, { force: true })
  }
})

describe('POST /api/reminders/preview 收件人解析', () => {
  it('服务端目录缓存未初始化时也能解析出产品负责人收件人', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    const eip = body.products.find((p) => p.productKey === 'eip')
    expect(eip).toBeTruthy()
    expect(eip.owners?.productManager?.[0]?.username).toBe('pm01')
    expect(body.recipientEmails).toContain(PM1_EMAIL)
    expect(body.recipientCount).toBe(1)
  })

  it('DB 中负责人更新后，下一次预览立即用新值（缓存不陈旧）', async () => {
    putCatalogWithPm('pm02', PM2_EMAIL)
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    const eip = body.products.find((p) => p.productKey === 'eip')
    expect(eip.owners?.productManager?.[0]?.username).toBe('pm02')
    expect(body.recipientEmails).toContain(PM2_EMAIL)
    expect(body.recipientEmails).not.toContain(PM1_EMAIL)
  })
})

describe('提醒产品展示名（中文）', () => {
  it('record 仅存 productKey（productName 为空）时，展示名用目录中文名而非英文 key', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    const vpc = body.products.find((p) => p.productKey === 'vpc')
    expect(vpc).toBeTruthy()
    expect(vpc.productName).toBe('虚拟私有云')
    expect(vpc.productName).not.toBe('vpc')
  })

  it('record 无 productKey 但 product 字段有产品名时，反查归组到真实产品（不落 unknown）', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.products.some((p) => p.productKey === 'unknown')).toBe(false)
    const vpc = body.products.find((p) => p.productKey === 'vpc')
    expect(vpc).toBeTruthy()
    // T-REM-NAME-1 应归入 vpc 组
    const inVpcGroup = vpc && vpc.distribution && vpc.distribution.complaintTickets >= 2
    expect(Boolean(inVpcGroup)).toBe(true)
  })

  it('孤儿决策（jira 表无对应 item）从 itemKey 恢复产品名归组，c: 孤儿显示「未知产品」', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    // 任何组都不得出现「未标注产品」
    expect(body.products.some((p) => p.productName === '未标注产品')).toBe(false)
    // q: 孤儿（q:ORPHAN-REMINDER:虚拟私有云:2026-07）应归入 vpc 组计入溯源
    const vpc = body.products.find((p) => p.productKey === 'vpc')
    expect(vpc?.distribution?.internalTraces).toBeGreaterThanOrEqual(1)
    // c: 孤儿（无产品段）空键组显示「未知产品」
    const unknownGroup = body.products.find((p) => p.productKey === '')
    if (unknownGroup) {
      expect(unknownGroup.productName).toBe('未知产品')
      expect(unknownGroup.distribution?.visitEvaluations).toBeGreaterThanOrEqual(1)
    }
  })
})

describe('待讨论工单（11-25 三态单向标记）入提醒', () => {
  it('discussionStatus=pending 计入 discussionPending 分布——tagStatus 正常的工单不因 needsReview 被跳过', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    const eip = body.products.find((p) => p.productKey === 'eip')
    expect(eip).toBeTruthy()
    // T-REM-DIS-1（analyzed+pending）+ T-REM-DIS-2（manual_review+pending）= 2；
    // T-REM-DIS-3（done）不进池。
    expect(eip.distribution.discussionPending).toBe(2)
  })

  it('双计口径：T-REM-DIS-2 同时在投诉待处理池与待讨论池，总数与两池独立相加一致', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    const eip = body.products.find((p) => p.productKey === 'eip')
    expect(eip).toBeTruthy()
    // 投诉池：T-REM-1 + T-REM-DIS-2（DIS-1 analyzed 不进投诉池）= 2
    expect(eip.distribution.complaintTickets).toBe(2)
    // 总数含待讨论：投诉2 + 待讨论2 ≥ 4（咨询统计另有计数）
    expect(eip.total).toBeGreaterThanOrEqual(
      eip.distribution.complaintTickets + eip.distribution.consultationTotal + eip.distribution.discussionPending,
    )
  })

  it('无 pending 工单的产品 discussionPending 为 0（vpc 组只有投诉/孤儿溯源）', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    const vpc = body.products.find((p) => p.productKey === 'vpc')
    expect(vpc).toBeTruthy()
    expect(vpc.distribution.discussionPending).toBe(0)
  })
})

describe('ownerEmails 按产品分组（12-03 预览分组明细取数）', () => {
  it('已配置负责人产品返回解析邮箱，且与收件人总集合同源；空键组为空数组', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/reminders/preview', payload: {} })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    // 前序用例已把目录 PM 换为 pm02（缓存不陈旧用例）——不硬编码 PM1，
    // 改验「分组邮箱 ⊆ 收件人总集」同源关系 + 至少一个已解析邮箱存在
    const configured = body.products.filter((p) => (p.ownerEmails?.length || 0) > 0)
    expect(configured.length).toBeGreaterThan(0)
    for (const p of configured) {
      for (const email of p.ownerEmails) {
        expect(body.recipientEmails).toContain(email)
      }
    }
    // 未配置负责人（c: 孤儿空键组）应为空数组——警示行判定输入
    const emptyGroup = body.products.find((p) => p.productKey === '')
    if (emptyGroup) {
      expect(Array.isArray(emptyGroup.ownerEmails)).toBe(true)
      expect(emptyGroup.ownerEmails.length).toBe(0)
    }
  })
})
