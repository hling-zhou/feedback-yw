import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

/**
 * T3 提醒邮件单测：dirtyDataReportScheduler（设计真源 §7，00:31~00:46 拍板）。
 * 覆盖：digest 构建（点名表/产品表/今日新增高中分项）、HTML 渲染（总览/点名/产品/平静日）、
 * sendDirtyReport 全分支（disabled/quiet/空收件组/通道缺失/成功/SMTP 抛错）、
 * 拉取链路触发（落库即发 00:46 拍板，enabled=false 静默跳过）。
 * 先例对齐 patrolReportScheduler.test.js：mock SMTP 注入、本地日期种子（11-21 纪律）。
 */
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-dirty-report-sch-'))
process.env.AUTH_DATABASE_PATH = path.join(TMP_DIR, 't.db')
process.env.SERVER_DATA_DIR = TMP_DIR
process.env.JWT_SECRET = 'test-jwt-secret-for-dirty-report-sch'

const sqliteMod = await import('./db.js').catch(() => null)
const sqliteAvailable = Boolean(sqliteMod?.getDb)
const { getDb, closeDb } = sqliteAvailable
  ? /** @type {typeof import('./db.js')} */ (sqliteMod)
  : /** @type {any} */ ({})

describe.skipIf(!sqliteAvailable)('dirtyDataReportScheduler 提醒邮件', () => {
  /** @type {any} */ let db = null
  /** @type {any[]} */ let sent = []
  /** @type {any} */ let mod = null
  /** @type {any} */ let restoreTransport = null
  /** @type {any} */ let smtp = null
  /** @type {any} */ let mailRepo = null
  let channelId = ''
  /** @type {string[]} */ let groupIds = []
  /** @type {any} */ let repo = null

  beforeAll(async () => {
    getDb()
    const { initBusinessSchema } = await import('./businessDb.js')
    initBusinessSchema()
    db = getDb()
    mod = await import('./dirtyDataReportScheduler.js')
    repo = await import('./dirtyDataRepository.js')
    // mock SMTP 传输（setMailTransportFactory 注入点，同巡检日报先例）
    smtp = await import('./mail/smtp.js')
    smtp.setMailTransportFactory(() => ({
      sendMail: async (msg) => {
        sent.push(msg)
        return { messageId: `mock-${sent.length}` }
      },
    }))
    restoreTransport = () => smtp.setMailTransportFactory(undefined)
    // 发信通道 + 收件人群组（两组跨组重复邮箱，验证合并）
    mailRepo = await import('./mailRepository.js')
    const channel = mailRepo.createMailChannel({
      dataSourceType: 'other', name: '竞对提醒通道', host: 'smtp.test.local', port: 465, secure: true,
      username: 'dirty@test.local', fromAddress: 'dirty@test.local', password: 'secret',
    })
    channelId = channel.id
    const g1 = mailRepo.createMailGroup({ name: '组A', emails: ['a1@test.local', 'a2@test.local'], cc: ['cc1@test.local'] })
    const g2 = mailRepo.createMailGroup({ name: '组B', emails: ['b1@test.local'], cc: ['cc1@test.local'] })
    groupIds = [g1.id, g2.id]
    // 关注账号：高/中/低各一显式入组（12-12 拍板：取消兜底低——rep_l 必须显式列低组才标低；过滤器也要求种子账号在清单内）
    repo.saveDirtyWatchedAccounts({ high: ['rep_h'], medium: ['rep_m'], low: ['rep_l'] })
  })

  afterAll(() => {
    restoreTransport?.()
    closeDb()
  })

  beforeEach(() => {
    sent = []
    db.prepare('DELETE FROM competitor_dirty_records').run()
    db.prepare("DELETE FROM meta WHERE key='competitor_dirty_report_state_v1'").run()
    mod.saveDirtyReportConfig({ enabled: true, groupIds, channelId, includeQuiet: true })
  })

  /** 本地日期拼串种子（11-21 纪律：toISOString 是 UTC，CST 凌晨会滑日）。 */
  const localTodayIso = (offsetDays = 0) => {
    const d = new Date(Date.now() + offsetDays * 24 * 3600 * 1000)
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00:00`
  }

  /** @returns {import('./dirtyDataRepository.js').DirtyRecordInput} */
  const makeInput = (overrides = {}) => ({
    poolId: 'CIDC-RP-45', group: '2',
    type: overrides.mainType || '网络', mainType: overrides.mainType || '网络',
    resid: overrides.resid, resname: `Subnet_${overrides.resid}`,
    reason: overrides.reason || 'evn_beier_resource不一致',
    userName: overrides.userName || 'rep_l', userId: `CIDC-U-${overrides.resid}`,
    resourceCreateTime: '2026-11-30 13:38:47',
    customerName: '中移苏研-测试组', customerId: 'CIDC-A-86d4',
    poolName: '广西-南宁3', region: '省级', raw: {},
  })

  /** 种 4 条：高/中/低待评估各 1 + 低已清理 1（全部今日；12-09 五态：结果反馈前须评估纳入）。 */
  const seedPending = () => {
    repo.insertDirtyRecords([
      makeInput({ resid: 'rp-h', userName: 'rep_h', mainType: '网络' }),
      makeInput({ resid: 'rp-m', userName: 'rep_m', mainType: '专线' }),
      makeInput({ resid: 'rp-l', userName: 'rep_l', mainType: '共享带宽' }),
      makeInput({ resid: 'rp-c', userName: 'rep_l', mainType: '网络' }),
    ], { pushedAt: localTodayIso() })
    const cleaned = repo.listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === 'rp-c')
    repo.markDirtyRecordAssess(cleaned.id, { decision: 'include' }, 'tester')
    repo.markDirtyRecordStatus(cleaned.id, 'cleaned', 'tester', { note: '已完成清理' })
  }

  const localDateStr = () => {
    const d = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }

  it('① digest 构建：点名表高/中带账号条数、低只报数；产品表带今日新增与高/中分项', () => {
    seedPending()
    const d = mod.buildDirtyDigest()
    expect(d.quiet).toBe(false)
    expect(d.total).toBe(4)
    expect(d.pending).toBe(3)
    expect(d.todayNew).toBe(4)
    expect(d.todayNewPriority).toEqual({ high: 1, medium: 1, low: 2 })
    expect(d.highMediumPending).toBe(2)
    // 点名表：高/中逐账号条数降序，低不点名
    expect(d.priorityRows.find((r) => r.priority === 'high')).toEqual({ priority: 'high', pending: 1, accounts: [{ name: 'rep_h', count: 1 }] })
    expect(d.priorityRows.find((r) => r.priority === 'medium')).toEqual({ priority: 'medium', pending: 1, accounts: [{ name: 'rep_m', count: 1 }] })
    expect(d.priorityRows.find((r) => r.priority === 'low').accounts).toEqual([])
    // 产品表：网络→虚拟私有云（2 条，1 高待处理+1 已清理，今日新增 2）；专线→云组网（1 中）；共享带宽→弹性公网IP（1 低，无高/中分项）
    const vpc = d.productRows.find((r) => r.product === '虚拟私有云')
    expect(vpc).toMatchObject({ total: 2, todayNew: 2, pending: 1, pendingHigh: 1, pendingMedium: 0, cleaned: 1 })
    expect(d.productRows.find((r) => r.product === '云组网')).toMatchObject({ total: 1, pending: 1, pendingMedium: 1 })
    expect(d.productRows.find((r) => r.product === '弹性公网IP')).toMatchObject({ total: 1, pending: 1, pendingHigh: 0, pendingMedium: 0 })
    // 总数排序：虚拟私有云(2) 在首位
    expect(d.productRows[0].product).toBe('虚拟私有云')
  })

  it('② digest 构建：空库 → quiet（pending=0）', () => {
    const d = mod.buildDirtyDigest()
    expect(d.quiet).toBe(true)
    expect(d.total).toBe(0)
    expect(d.pending).toBe(0)
    expect(d.productRows).toEqual([])
  })

  it('③ HTML 非平静：总览/点名表/产品表/直达链接；appUrl 缺省纯文本', () => {
    seedPending()
    const d = mod.buildDirtyDigest()
    const html = mod.renderDirtyDigestHtml(d)
    // 总览行（12-09 五态：待处理 = 待评估/待清理两阶段合计，行内带分解）
    expect(html).toContain('数据不一致待处理提醒')
    expect(html).toContain(`待处理 <strong style="color:#d4380d;">3</strong> 条（待评估 3 / 待清理 0）`)
    expect(html).toContain('今日新增 <strong>4</strong> 条（高 1 / 中 1）')
    // 点名表：高/中账号（条数），低只报数
    expect(html).toContain('高/中优先级待处理 2 条')
    expect(html).toContain('rep_h（1）')
    expect(html).toContain('rep_m（1）')
    expect(html).toContain('（不点名，只报数）')
    // 产品表：今日新增与高/中分项（待清理列）
    expect(html).toContain('2（今日新增 2）')
    expect(html).toContain('高 1 / 中 1')
    // appUrl 缺省 → 纯文本无链接
    expect(html).not.toContain('<a href')
    // 带 appUrl → 直达链接（12-09 五态深链：unassessed/included）
    const html2 = mod.renderDirtyDigestHtml(d, { appUrl: 'http://x.test/' })
    expect(html2).toContain('<a href="http://x.test/competitor-dirty?priority=high&amp;status=unassessed"')
  })

  it('④ HTML 平静日：绿色简报、无点名表', () => {
    const d = mod.buildDirtyDigest()
    const html = mod.renderDirtyDigestHtml(d)
    expect(html).toContain('已全部处理完毕')
    expect(html).not.toContain('高/中优先级待处理')
    expect(html).not.toContain('不点名')
  })

  it('⑤ sendDirtyReport：enabled=false → skipped=disabled 不发', async () => {
    mod.saveDirtyReportConfig({ enabled: false, groupIds, channelId, includeQuiet: true })
    seedPending()
    const r = await mod.sendDirtyReport({ trigger: 'manual' })
    expect(r.skipped).toBe('disabled')
    expect(sent.length).toBe(0)
  })

  it('⑥ sendDirtyReport：平静日 includeQuiet=false 跳过；=true 发平静简报', async () => {
    // 空库 → quiet；includeQuiet=false → skipped 且状态落 quiet_skipped
    mod.saveDirtyReportConfig({ enabled: true, groupIds, channelId, includeQuiet: false })
    const r1 = await mod.sendDirtyReport({ trigger: 'ingestion' })
    expect(r1.skipped).toBe('quiet')
    expect(sent.length).toBe(0)
    expect(mod.readDirtyReportState().lastResult).toBe('quiet_skipped')
    expect(mod.readDirtyReportState().lastTrigger).toBe('ingestion')
    // includeQuiet=true（默认）→ 平静简报发出
    mod.saveDirtyReportConfig({ enabled: true, groupIds, channelId, includeQuiet: true })
    const r2 = await mod.sendDirtyReport({ trigger: 'ingestion' })
    expect(r2.ok).toBe(true)
    expect(sent.length).toBe(1)
    expect(sent[0].subject).toBe(`【竞对保障】数据不一致处理简报 · ${localDateStr()} · 已全部处理完毕`)
    expect(sent[0].html).toContain('已全部处理完毕')
  })

  it('⑥b sendDirtyReport 接线公共地址：setPublicAppUrl 后邮件 html 含直达链接；未配置则纯文本', async () => {
    // 未配置公共地址 → 纯文本无 <a href>（先例同 patrolReportBuilder：配置驱动，缺省降级）
    mod.saveDirtyReportConfig({ enabled: true, groupIds, channelId, includeQuiet: true })
    await mod.sendDirtyReport({ trigger: 'ingestion' })
    expect(sent.length).toBe(1)
    expect(sent[0].html).not.toContain('<a href')
    // 配置后 → 处理入口渲染为直达链接（getPublicAppUrl 接线，12-08 修复）
    mailRepo.setPublicAppUrl('http://portal.test.local')
    const r = await mod.sendDirtyReport({ trigger: 'ingestion' })
    expect(r.ok).toBe(true)
    expect(sent.length).toBe(2)
    // 平静日模板：处理入口 = 纯页面链接（点名表行内带查询串的链接是非平静日形态）
    expect(sent[1].html).toContain('<a href="http://portal.test.local/competitor-dirty"')
    // 清理：不留公共地址污染其他用例
    mailRepo.setPublicAppUrl('')
  })

  it('⑦ sendDirtyReport：收件人群组为空 → ok=false 状态+审计落 error', async () => {
    seedPending()
    mod.saveDirtyReportConfig({ enabled: true, groupIds: [], channelId, includeQuiet: true })
    const r = await mod.sendDirtyReport({ trigger: 'manual' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('收件人群组为空')
    expect(sent.length).toBe(0)
    expect(mod.readDirtyReportState().lastResult).toBe('error')
    // logAudit 主键是 randomId 随机串，ORDER BY id DESC 是随机字典序不可靠——用 rowid 物理序
    const audit = db.prepare("SELECT detail_json d FROM audit_log WHERE action='competitor_dirty.report_send' ORDER BY rowid DESC LIMIT 1").get()
    expect(JSON.parse(String(audit.d)).result).toBe('error')
  })

  it('⑧ sendDirtyReport：通道缺失 → ok=false 提示去 Settings 维护', async () => {
    seedPending()
    mod.saveDirtyReportConfig({ enabled: true, groupIds, channelId: 'no-such-channel', includeQuiet: true })
    const r = await mod.sendDirtyReport({ trigger: 'manual' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未在提醒设置中选择发信通道')
    expect(sent.length).toBe(0)
  })

  it('⑨ 全链路：种 3 条待处理 → 发提醒（subject/点名/产品/to 合并/cc 去重），状态+审计 ok', async () => {
    seedPending()
    const r = await mod.sendDirtyReport({ trigger: 'ingestion' })
    expect(r.ok).toBe(true)
    expect(sent.length).toBe(1)
    expect(sent[0].subject).toBe(`【竞对保障】数据不一致待处理提醒 · ${localDateStr()} · 待处理 3 条`)
    // to 合并（两组无重叠邮箱）；cc 跨组重复去重为一份
    expect(sent[0].to.split(', ').sort()).toEqual(['a1@test.local', 'a2@test.local', 'b1@test.local'])
    expect(sent[0].cc).toBe('cc1@test.local')
    expect(sent[0].html).toContain('rep_h（1）')
    expect(sent[0].html).toContain('虚拟私有云')
    expect(sent[0].text).toContain('待处理 3 条')
    // 状态 + 审计
    expect(mod.readDirtyReportState().lastResult).toBe('ok')
    expect(mod.readDirtyReportState().lastTrigger).toBe('ingestion')
    const audit = db.prepare("SELECT detail_json d FROM audit_log WHERE action='competitor_dirty.report_send' ORDER BY rowid DESC LIMIT 1").get()
    const detail = JSON.parse(String(audit.d))
    expect(detail.result).toBe('ok')
    expect(detail.trigger).toBe('ingestion')
    expect(detail.to).toBe(3)
  })

  it('⑩ SMTP 抛错 → ok=false，error 透传且状态落 error', async () => {
    seedPending()
    smtp.setMailTransportFactory(() => ({
      sendMail: async () => { throw new Error('boom-smtp') },
    }))
    try {
      const r = await mod.sendDirtyReport({ trigger: 'ingestion' })
      expect(r.ok).toBe(false)
      expect(r.error).toBe('boom-smtp')
      expect(mod.readDirtyReportState().lastResult).toBe('error')
      expect(mod.readDirtyReportState().lastError).toBe('boom-smtp')
    } finally {
      smtp.setMailTransportFactory(() => ({
        sendMail: async (msg) => { sent.push(msg); return { messageId: `mock-${sent.length}` } },
      }))
    }
  })

  it('⑪ 拉取链路触发：enabled=false 静默跳过；enabled 落库即发（00:46 拍板）', async () => {
    mod.saveDirtyReportConfig({ enabled: false, groupIds, channelId, includeQuiet: true })
    const r1 = await mod.maybeSendDirtyReportAfterIngestion({ trigger: 'ingestion', inserted: 3, skipped: 0 })
    expect(r1.skipped).toBe('disabled')
    expect(sent.length).toBe(0)
    // enabled + 有待处理 → 发
    mod.saveDirtyReportConfig({ enabled: true, groupIds, channelId, includeQuiet: true })
    seedPending()
    const r2 = await mod.maybeSendDirtyReportAfterIngestion({ trigger: 'ingestion', inserted: 4, skipped: 0 })
    expect(r2.ok).toBe(true)
    expect(sent.length).toBe(1)
    expect(mod.readDirtyReportState().lastTrigger).toBe('ingestion')
  })

  /** 种复现场景：1 条已清理且再次出现（count=2）+ 可选 1 条待评估。 @returns {string} 复现行 resid */
  const seedRecurring = ({ withPending = true } = {}) => {
    repo.insertDirtyRecords([makeInput({ resid: 'rc-1', userName: 'rep_l', mainType: '网络' })], { pushedAt: localTodayIso() })
    const cleaned = repo.listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === 'rc-1')
    repo.markDirtyRecordAssess(cleaned.id, { decision: 'include' }, 'zhangsan')
    repo.markDirtyRecordStatus(cleaned.id, 'cleaned', 'zhangsan', { note: '已完成清理' })
    // 再次出现两次：第一次 count=1；第二次改 last_seen 为昨天再拉 → 跨天 count=2
    repo.insertDirtyRecords([makeInput({ resid: 'rc-1', userName: 'rep_l', mainType: '网络' })], { pushedAt: localTodayIso() })
    db.prepare('UPDATE competitor_dirty_records SET recurring_last_seen_at = ? WHERE id = ?').run(
      new Date(Date.now() - 24 * 3600 * 1000).toISOString(), cleaned.id,
    )
    repo.insertDirtyRecords([makeInput({ resid: 'rc-1', userName: 'rep_l', mainType: '网络' })], { pushedAt: localTodayIso() })
    if (withPending) {
      repo.insertDirtyRecords([makeInput({ resid: 'rc-p', userName: 'rep_m', mainType: '专线' })], { pushedAt: localTodayIso() })
    }
    return 'rc-1'
  }

  it('⑫ 复现警示（12-17）：digest 带 recurringTotal/recurringRows；主题含「⚠复现 N 条」；警示块置顶含清理人与直达链接', () => {
    seedRecurring()
    const digest = mod.buildDirtyDigest()
    expect(digest.recurringTotal).toBe(1)
    expect(digest.recurringRows).toHaveLength(1)
    expect(digest.recurringRows[0]).toMatchObject({ resid: 'rc-1', count: 2, cleanedBy: 'zhangsan' })
    expect(digest.quiet).toBe(false)

    const subject = mod.buildDirtyReportSubject(digest)
    expect(subject).toContain('⚠复现 1 条')
    expect(subject).toContain('待处理 1 条')
    expect(subject).not.toContain('已全部处理完毕')

    const html = mod.renderDirtyDigestHtml(digest, { appUrl: 'https://app.test.local' })
    expect(html).toContain('已清理记录复现 1 条，疑似清理不彻底')
    expect(html).toContain('zhangsan')
    expect(html).toContain('rc-1')
    expect(html).toContain('href="https://app.test.local/competitor-dirty?status=cleaned&amp;recurring=1"')
    // 警示块在总览行之前（收件人第一眼看到）
    expect(html.indexOf('疑似清理不彻底')).toBeLessThan(html.indexOf('竞对保障 · 数据不一致待处理提醒</strong>'))
  })

  it('⑬ 复现=0 回归：主题与 HTML 与改前形态一致——不含「复现」字样、无警示块', () => {
    seedPending()
    const digest = mod.buildDirtyDigest()
    expect(digest.recurringTotal).toBe(0)
    expect(digest.recurringRows).toHaveLength(0)
    const subject = mod.buildDirtyReportSubject(digest)
    expect(subject).not.toContain('复现')
    expect(subject).toBe(`【竞对保障】数据不一致待处理提醒 · ${digest.date} · 待处理 ${digest.pending} 条`)
    const html = mod.renderDirtyDigestHtml(digest, { appUrl: 'https://app.test.local' })
    expect(html).not.toContain('复现')
    expect(html).not.toContain('status=cleaned&amp;recurring=1')
    // 空库平静日形态不变
    db.prepare('DELETE FROM competitor_dirty_records').run()
    const empty = mod.buildDirtyDigest()
    expect(empty.quiet).toBe(true)
    expect(mod.buildDirtyReportSubject(empty)).toBe(`【竞对保障】数据不一致处理简报 · ${empty.date} · 已全部处理完毕`)
  })

  it('⑭ 待处理=0 但有复现：不走平静日模板（「已全部处理完毕」与复现自相矛盾）；includeQuiet=false 也必须发', async () => {
    seedRecurring({ withPending: false })
    const digest = mod.buildDirtyDigest()
    expect(digest.pending).toBe(0)
    expect(digest.recurringTotal).toBe(1)
    expect(digest.quiet).toBe(false)
    const html = mod.renderDirtyDigestHtml(digest, { appUrl: 'https://app.test.local' })
    expect(html).not.toContain('已全部处理完毕')
    expect(html).toContain('已清理记录复现 1 条')

    // 平静日开关关掉也不能压掉复现警示
    mod.saveDirtyReportConfig({ enabled: true, groupIds, channelId, includeQuiet: false })
    const r = await mod.sendDirtyReport({ trigger: 'test' })
    expect(r.ok).toBe(true)
    expect(r.skipped).toBeUndefined()
    expect(sent.length).toBe(1)
    expect(sent[0].subject).toContain('⚠复现 1 条')
    expect(sent[0].text).toContain('已清理记录复现 1 条')
  })

  it('⑮ 复现发送成功：审计日志带 recurring 数', async () => {
    seedRecurring()
    const r = await mod.sendDirtyReport({ trigger: 'test' })
    expect(r.ok).toBe(true)
    // 审计断言形态对齐同文件 ⑦⑨ 用例：直查 audit_log 表
    const audit = db.prepare("SELECT detail_json d FROM audit_log WHERE action='competitor_dirty.report_send' ORDER BY rowid DESC LIMIT 1").get()
    expect(JSON.parse(audit.d).recurring).toBe(1)
  })
})
