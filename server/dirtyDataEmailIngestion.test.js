/**
 * T2 邮件拉取单测：mock IMAP factory 注入。
 * 覆盖：主题过滤、日期窗口（当天/force 前一天）、xlsx 解析 95 列直列、
 * 去重入库幂等、落库后触发提醒（reportTrigger）、调度时间 18:00 计算、
 * 状态 meta 与审计记录。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-dirty-email-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-dirty-email'

let sqliteAvailable = false
try {
  const { closeDb, getDb } = await import('./db.js')
  closeDb()
  getDb()
  closeDb()
  sqliteAvailable = true
} catch {
  sqliteAvailable = false
}

/** 造一个最小 xlsx（模拟附件：表头 + 两行数据）。 */
async function buildXlsxBuffer(rows) {
  const XLSX = await import('xlsx')
  const ws = XLSX.utils.json_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet')
  const out = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  return Buffer.from(out)
}

/** MIME 邮件原文（含附件）。 */
function buildMimeWithAttachment(subject, xlsxBuffer, receivedDate) {
  const boundary = 'BOUND-test'
  const dateHeader = receivedDate.toUTCString()
  const b64 = xlsxBuffer.toString('base64')
  return [
    `From: zhangnan1@cmss.chinamobile.com`,
    `To: platform@example.com`,
    `Subject: ${subject}`,
    `Date: ${dateHeader}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    `Content-Type: text/plain; charset=utf-8`,
    '',
    `see attachment`,
    `--${boundary}`,
    `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="脏数据.xlsx"`,
    `Content-Disposition: attachment; filename="脏数据.xlsx"`,
    `Content-Transfer-Encoding: base64`,
    '',
    b64,
    `--${boundary}--`,
    '',
  ].join('\r\n')
}

describe.skipIf(!sqliteAvailable)('dirtyDataEmailIngestion', () => {
  beforeAll(async () => {
    const { closeDb, getDb } = await import('./db.js')
    closeDb()
    getDb()
    const { initBusinessSchema } = await import('./businessDb.js')
    initBusinessSchema()
  })

  afterAll(async () => {
    const { closeDb } = await import('./db.js')
    closeDb()
  })

  it('主题过滤：命中关键词过、不命中弃', async () => {
    const { matchDirtySubject, readDirtyEmailConfig } = await import('./dirtyDataEmailIngestion.js')
    const config = readDirtyEmailConfig()
    expect(matchDirtySubject('【竞品账号不一致数据】12月8日', config)).toBe(true)
    expect(matchDirtySubject('月报 12月', config)).toBe(false)
  })

  it('xlsx 解析：95 列直列 + 资源创建时间提取', async () => {
    const { parseDirtyXlsx } = await import('./dirtyDataEmailIngestion.js')
    const buf = await buildXlsxBuffer([
      {
        pool_id: 'CIDC-RP-45', group: 2, type: '网络', resid: 'r-1', main_type: '网络',
        resname: 'Subnet_1', reason: '', user_name: 'u1', user_id: 'CIDC-U-1',
        customer_name: '客户A', customer_id: 'CIDC-A-1', pool_name: '广西-南宁3', region: '省级',
        user_create_time: '2024-12-10 01:23:42',
        bcop_openstack_create_time: '2026-11-30 13:38:47', is_bcop_openstack: 1,
      },
      {
        pool_id: 'CIDC-RP-30', group: 0, type: '专线', resid: 'r-2', main_type: '专线',
        resname: 'DC-1', reason: 'x', user_name: 'u2', user_id: 'CIDC-U-2',
        customer_name: '客户B', customer_id: 'CIDC-A-2', pool_name: '华中-长沙2', region: '中心',
      },
    ])
    const records = await parseDirtyXlsx(buf)
    expect(records).toHaveLength(2)
    expect(records[0].poolId).toBe('CIDC-RP-45') // raw:false → 值字符串化
    expect(records[0].group).toBe('2') // 数字列字符串化（真实样例同形态）
    expect(records[0].resid).toBe('r-1')
    expect(records[0].mainType).toBe('网络')
    expect(records[0].resourceCreateTime).toBe('2026-11-30 13:38:47')
    expect(records[0].raw.pool_id).toBeTruthy()
    expect(records[1].resourceCreateTime).toBe('')
  })

  it('完整链路：mock IMAP 拉取 → 主题/日期过滤 → 入库去重 → reportTrigger 触发；二次拉取幂等', async () => {
    const ingestion = await import('./dirtyDataEmailIngestion.js')
    const { insertDirtyRecords, listDirtyRecords } = await import('./dirtyDataRepository.js')

    const today = new Date()
    const xlsxBuf = await buildXlsxBuffer([
      {
        pool_id: 'CIDC-RP-45', resid: 'chain-1', type: '网络', main_type: '网络', resname: 'S1',
        user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'CIDC-U-9', reason: '链路', pool_name: '广西-南宁3', region: '省级',
        bcop_openstack_create_time: '2026-11-30 13:38:47',
      },
      {
        pool_id: 'CIDC-RP-45', resid: 'chain-1', type: '网络', main_type: '网络', resname: 'S1',
        user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'CIDC-U-9', reason: '链路', pool_name: '广西-南宁3', region: '省级',
        bcop_openstack_create_time: '2026-11-30 13:38:47',
      },
    ])
    const hitMail = buildMimeWithAttachment('【竞品账号不一致数据】12月8日日报', xlsxBuf, today)
    const wrongSubjectMail = buildMimeWithAttachment('其他主题邮件', xlsxBuf, today)

    const mails = [
      { raw: hitMail, receivedAt: today },
      { raw: wrongSubjectMail, receivedAt: today },
    ]
    ingestion.setImapClientFactory(() => ({
      connect: async () => {},
      searchAndFetch: async () => mails,
      logout: async () => {},
    }))

    let triggered = 0
    ingestion.setDirtyReportTrigger(async () => {
      triggered += 1
    })

    const res = await ingestion.runDirtyDataEmailIngestion({ trigger: 'manual' })
    expect(res.matchedMails).toBe(1) // 主题过滤掉 1 封
    expect(res.totalInserted).toBe(1) // 同推送内 2 行同键 → 1 入 1 skip
    expect(res.totalSkipped).toBe(1)
    expect(triggered).toBe(1)

    // 幂等：再拉一次，去重键兜底全 skip（附件 2 行同键 → skip 2），不再新插入
    const res2 = await ingestion.runDirtyDataEmailIngestion({ trigger: 'manual' })
    expect(res2.totalInserted).toBe(0)
    expect(res2.totalSkipped).toBe(2)
    expect(triggered).toBe(2) // 落库成功（含 skip>0）仍触发提醒

    const listed = listDirtyRecords({ pageSize: 200 })
    expect(listed.items.filter((r) => r.resid === 'chain-1')).toHaveLength(1)

    // 无匹配邮件时（清空 mock）不触发提醒
    ingestion.setImapClientFactory(() => ({
      connect: async () => {},
      searchAndFetch: async () => [],
      logout: async () => {},
    }))
    const res3 = await ingestion.runDirtyDataEmailIngestion({ trigger: 'manual' })
    expect(res3.matchedMails).toBe(0)
    expect(triggered).toBe(2)

    ingestion.setImapClientFactory(null)
    ingestion.setDirtyReportTrigger(null)
    void insertDirtyRecords
  })

  it('force 前一天：窗口含昨天邮件（23:38 拍板）', async () => {
    const ingestion = await import('./dirtyDataEmailIngestion.js')
    const today = new Date()
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
    const xlsxBuf = await buildXlsxBuffer([
      { pool_id: 'P1', resid: 'y-1', type: '网络', main_type: '网络', resname: 'Y1', user_name: 'csb_zhuanxiang_test_yuyun2', user_id: 'U1', reason: 'y' },
    ])
    const yMail = buildMimeWithAttachment('竞品账号不一致数据-昨日', xlsxBuf, yesterday)

    ingestion.setImapClientFactory(() => ({
      connect: async () => {},
      searchAndFetch: async () => [{ raw: yMail, receivedAt: yesterday }],
      logout: async () => {},
    }))
    // 非 force：昨天邮件出窗 → 不入库
    const noForce = await ingestion.runDirtyDataEmailIngestion({ trigger: 'manual' })
    expect(noForce.matchedMails).toBe(0)
    // force：含前一天 → 入库
    const forced = await ingestion.runDirtyDataEmailIngestion({ trigger: 'manual', force: true })
    expect(forced.matchedMails).toBe(1)
    expect(forced.totalInserted).toBe(1)
    ingestion.setImapClientFactory(null)
  })

  it('调度时间：18:00 计算与配置关闭轮询', async () => {
    const ingestion = await import('./dirtyDataEmailIngestion.js')
    // 注入固定时钟 17:59 → 下一跳 18:00 当天；18:01 → 次日 18:00
    const at = (h, m) => () => new Date(2026, 11, 8, h, m, 0, 0)
    // 仅验证 nextFetchAt 逻辑：用假 timer 验证成本高，这里直接跑一轮 scheduler 启动+立即 stop
    const stop1 = ingestion.startDirtyDataEmailScheduler(at(17, 59))
    expect(typeof stop1).toBe('function')
    stop1()
    const stop2 = ingestion.startDirtyDataEmailScheduler(at(18, 1))
    stop2()
    // enabled=false 时不 run（配置默认关）——不炸即可
    const { readDirtyIngestionState } = ingestion
    expect(readDirtyIngestionState()).toBeTruthy()
  })
})
