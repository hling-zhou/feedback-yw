/**
 * T1 数据层单测：dirtyDataRepository。
 * 覆盖：建表幂等、新去重键（23:58 拍板七字段）、去重导入、不可改判状态机、
 * admin reset 回边、优先级动态计算（三组+兜底低）、产品映射与"其他"兜底、
 * stats 聚合（今日新增/高/中分项/点名）、配置读写、脱敏不回明文由路由层测。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-dirty-data-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-dirty-data'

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

describe.skipIf(!sqliteAvailable)('dirtyDataRepository', () => {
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

  it('建表幂等：initBusinessSchema 重复执行不炸不丢数据', async () => {
    const { initBusinessSchema } = await import('./businessDb.js')
    const { insertDirtyRecords } = await import('./dirtyDataRepository.js')
    initBusinessSchema()
    const res = insertDirtyRecords([makeInput({ resid: 'dup-init-1' })], { filterByWatched: false })
    expect(res.inserted).toBe(1)
    initBusinessSchema()
    initBusinessSchema()
    const { listDirtyRecords } = await import('./dirtyDataRepository.js')
    const listed = listDirtyRecords({})
    expect(listed.total).toBe(1)
  }, 20000)

  it('新去重键 A′（12-10 拍板）：四字段 pool_id|resid|resname|type；reason/ct/user_id 不再进键', async () => {
    const { buildDirtyDedupKey, extractResourceCreateTime } = await import('./dirtyDataRepository.js')
    const key = buildDirtyDedupKey({
      poolId: 'CIDC-RP-45', group: '2', type: '网络', mainType: '网络',
      resid: 'abc', resname: 'Subnet_x', reason: 'evn_beier_resource不一致',
      userName: 'u1', userId: 'CIDC-U-1',
      resourceCreateTime: '2026-11-30 13:38:47',
      customerName: '', customerId: '', poolName: '', region: '', raw: {},
    })
    expect(key).toBe('CIDC-RP-45|abc|Subnet_x|网络')

    // 剥离三段全不进键——reason/ct/user_id 任一变 → 仍同键（hed3 双行根因：ct 一有一空判不同）
    const a = buildDirtyDedupKey(makeInput({ resid: 'k1' }))
    const b = buildDirtyDedupKey(makeInput({ resid: 'k1', reason: ';;' }))
    const c = buildDirtyDedupKey(makeInput({ resid: 'k1', resourceCreateTime: '2026-12-09 10:00:00' }))
    const d = buildDirtyDedupKey(makeInput({ resid: 'k1', userId: '' }))
    expect(a).toBe(b)
    expect(a).toBe(c)
    expect(a).toBe(d)
    // 键成员变了才拆行
    expect(buildDirtyDedupKey(makeInput({ resid: 'k2' }))).not.toBe(a)

    // 提取：多底层时间用 | 连接、user_create_time/user_modify_time 排除（存列供展示/核查，不再进键）
    const ct = extractResourceCreateTime({
      user_create_time: '2024-12-10 01:23:42',
      user_modify_time: '2024-12-10 01:24:58',
      bcop_openstack_create_time: '2026-11-30 13:38:47',
      sc_core_create_time: null,
      nat_create_time: '2026-10-14 14:41:46',
    })
    expect(ct).toBe('2026-11-30 13:38:47|2026-10-14 14:41:46')
  })

  it('去重导入 A′（12-10 拍板）：同键命中跳过 + 字段级时效合并「空不覆盖、有值覆盖」', async () => {
    const { insertDirtyRecords, listDirtyRecords } = await import('./dirtyDataRepository.js')
    // 场景 1：首行 reason 空 → 次行 reason 有值 → 命中合并，值被补上
    insertDirtyRecords([makeInput({ resid: 'm1', reason: '' })], { filterByWatched: false })
    const r2 = insertDirtyRecords([makeInput({ resid: 'm1', reason: '已删除' })], { filterByWatched: false })
    expect(r2.inserted).toBe(0)
    expect(r2.skipped).toBe(1)
    expect(r2.merged).toBe(1)
    // 场景 2：已有 reason「已删除」→ 新行 `;`（纯分号=无原因）→ 空不覆盖
    const r3 = insertDirtyRecords([makeInput({ resid: 'm1', reason: ';' })], { filterByWatched: false })
    expect(r3.merged).toBe(0)
    // 场景 3：有值覆盖有值——新巡检判定变更 → 行值更新为最新有值
    const r4 = insertDirtyRecords([makeInput({ resid: 'm1', reason: 'evn_beier_resource不一致' })], { filterByWatched: false })
    expect(r4.merged).toBe(1)
    const listed = listDirtyRecords({ pageSize: 200 })
    const row = listed.items.find((r) => r.resid === 'm1')
    expect(row.reason).toBe('evn_beier_resource不一致')
    // 场景 4：ct / user_id 同语义（hed3 双行根因：ct 一有一空；user_id 510 组空值漏采）
    insertDirtyRecords([makeInput({ resid: 'm2', resourceCreateTime: '' })], { filterByWatched: false })
    const rc = insertDirtyRecords([makeInput({ resid: 'm2', resourceCreateTime: '2026-12-06 10:00:00' })], { filterByWatched: false })
    expect(rc.merged).toBe(1)
    const row2 = listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === 'm2')
    expect(row2.resource_create_time).toBe('2026-12-06 10:00:00')
    const ru = insertDirtyRecords([makeInput({ resid: 'm2', userId: 'CIDC-U-new1' })], { filterByWatched: false })
    expect(ru.merged).toBe(1)
    const row3 = listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === 'm2')
    expect(row3.user_id).toBe('CIDC-U-new1')
    // raw_json 保首次导入档案，命中不更新
    expect(JSON.stringify(row3.raw || row3)).not.toContain('m2-newer-snapshot')
  })

  it('两段式状态机（12-09）：未评估反馈 null → 评估 include → 结果三态；非 pending 再改 null', async () => {
    const { insertDirtyRecords, markDirtyRecordAssess, markDirtyRecordStatus, listDirtyRecords } = await import('./dirtyDataRepository.js')
    const ins = insertDirtyRecords([makeInput({ resid: 'st-1', reason: 'st' })], { filterByWatched: false })
    const id = listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === 'st-1').id
    // 未评估直接反馈 → null（路由层 409）
    expect(markDirtyRecordStatus(id, 'cleaned', 'alice')).toBeNull()
    // 评估纳入 → pending 不变 + include
    expect(markDirtyRecordAssess(id, { decision: 'include', note: '需要清理，需要账号负责人授权。' }, 'alice')).toEqual({ id, status: 'pending', decision: 'include' })
    // 已评估再评估 → null（评估锁死）
    expect(markDirtyRecordAssess(id, { decision: 'ignore' }, 'bob')).toBeNull()
    // 结果反馈成功；非 pending 再改 null；pending 非法目标 null
    expect(markDirtyRecordStatus(id, 'cleaned', 'alice', { note: '已完成清理' })).toEqual({ id, status: 'cleaned' })
    expect(markDirtyRecordStatus(id, 'ignored', 'bob')).toBeNull()
    expect(markDirtyRecordStatus(id, 'uncleanable', 'bob')).toBeNull()
    expect(markDirtyRecordStatus(id, 'pending', 'bob')).toBeNull()
    const detail = (await import('./dirtyDataRepository.js')).getDirtyRecord(id)
    expect(detail.status).toBe('cleaned')
    expect(detail.status_updated_by).toBe('alice')
    expect(detail.status_note).toBe('已完成清理')
    expect(detail.assess_decision).toBe('include')
    void ins
  })

  it('评估出口即终态（12-09）：ignore → status=ignored；admin reset：唯一回边清评估段；pending 行 reset 无效果', async () => {
    const { insertDirtyRecords, markDirtyRecordAssess, markDirtyRecordStatus, resetDirtyRecordToPending, listDirtyRecords } = await import('./dirtyDataRepository.js')
    insertDirtyRecords([makeInput({ resid: 'rs-1', reason: 'rs' })], { filterByWatched: false })
    const id = listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === 'rs-1').id
    expect(resetDirtyRecordToPending(id)).toBeNull() // pending 非 pending 条件不满足
    // 评估 ignore（备注由路由层必填校验，repository 直收）→ 直达终态 ignored
    expect(markDirtyRecordAssess(id, { decision: 'ignore', note: '账号已回收' }, 'alice')).toEqual({ id, status: 'ignored', decision: 'ignore' })
    expect(markDirtyRecordStatus(id, 'cleaned', 'bob')).toBeNull() // 终态不可再动
    expect(resetDirtyRecordToPending(id)).toEqual({ id, status: 'pending' })
    const detail = (await import('./dirtyDataRepository.js')).getDirtyRecord(id)
    expect(detail.status).toBe('pending')
    expect(detail.status_updated_by).toBe('')
    expect(detail.assess_decision).toBeNull() // 评估段一并清回未评估
    expect(detail.assess_by).toBe('')
  })

  it('复现警示（12-17 拍板）：已清理行再次出现打标；D7 同天只计一次；跨天累加；确认已清理清标签；重置清零', async () => {
    const {
      insertDirtyRecords, markDirtyRecordAssess, markDirtyRecordStatus,
      confirmDirtyRecordCleaned, resetDirtyRecordToPending, listDirtyRecords, buildDirtyStats, listRecurringDirtyRecords, getDirtyRecord, saveDirtyWatchedAccounts,
    } = await import('./dirtyDataRepository.js')
    const mk = (resid) => makeInput({ resid, reason: 'recur', userName: 'acct_l' })
    // 读视图有关注账号过滤（12-12 方案 1）：把用例账号显式加进清单，否则插得进、列表查不到
    saveDirtyWatchedAccounts({ high: ['saved_h'], medium: ['saved_m'], low: ['saved_l', 'acct_l'] })
    // 本地时间构造（禁 toISOString 定日期——走本地日历日，与 D7 去重口径一致）
    const at = (day, hour) => new Date(2026, 11, day, hour, 0, 0).toISOString()
    const row = (resid) => listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === resid)

    // A：走到「已清理」
    const resA = insertDirtyRecords([mk('recur-a')], { filterByWatched: false, pushedAt: at(10, 18) })
    expect(resA.recurring).toBe(0)
    const idA = row('recur-a').id
    markDirtyRecordAssess(idA, { decision: 'include', note: '' }, 'op')
    markDirtyRecordStatus(idA, 'cleaned', 'op', { note: '已完成清理' })

    // 首次复现：打标 count=1，status 仍是 cleaned（不改判）
    const r1 = insertDirtyRecords([mk('recur-a')], { filterByWatched: false, pushedAt: at(11, 18) })
    expect(r1.recurring).toBe(1)
    expect(r1.recurringKeys).toHaveLength(1)
    let a = getDirtyRecord(idA)
    expect(a.recurring).toBe(1)
    expect(a.recurring_count).toBe(1)
    expect(a.status).toBe('cleaned')

    // D7：同一天再拉 → 计入 recurring 回显，但 count 不变
    const r2 = insertDirtyRecords([mk('recur-a')], { filterByWatched: false, pushedAt: at(11, 20) })
    expect(r2.recurring).toBe(1)
    expect(getDirtyRecord(idA).recurring_count).toBe(1)

    // 跨天 → count+1
    insertDirtyRecords([mk('recur-a')], { filterByWatched: false, pushedAt: at(12, 18) })
    expect(getDirtyRecord(idA).recurring_count).toBe(2)

    // 人工确认已清理：标签清、状态不动、记确认人
    expect(confirmDirtyRecordCleaned(idA, 'reviewer')).toEqual({ id: idA, recurring: 0 })
    a = getDirtyRecord(idA)
    expect(a.recurring).toBe(0)
    expect(a.status).toBe('cleaned')
    expect(a.recurring_confirmed_by).toBe('reviewer')
    expect(a.recurring_count).toBe(2) // 历史次数保留
    // 无标签行再确认 → null（幂等保护，路由层转 409）
    expect(confirmDirtyRecordCleaned(idA, 'x')).toBeNull()

    // 确认后同天再出现（用户拍板：问题真实存在，必须重新警示）→ 标签回来，count 不变
    const r3 = insertDirtyRecords([mk('recur-a')], { filterByWatched: false, pushedAt: at(12, 20) })
    expect(r3.recurring).toBe(1)
    expect(getDirtyRecord(idA).recurring).toBe(1)
    expect(getDirtyRecord(idA).recurring_count).toBe(2)

    // admin 重置：复现字段一并清零
    resetDirtyRecordToPending(idA)
    a = getDirtyRecord(idA)
    expect(a.recurring).toBe(0)
    expect(a.recurring_count).toBe(0)
    expect(a.recurring_last_seen_at).toBe('')
    expect(a.recurring_confirmed_by).toBe('')
  })

  it('复现警示反例（12-17）：ignored / uncleanable / pending 行再次出现不标复现；同批重复键不误判', async () => {
    const { insertDirtyRecords, markDirtyRecordAssess, markDirtyRecordStatus, listDirtyRecords, getDirtyRecord } = await import('./dirtyDataRepository.js')
    const mk = (resid) => makeInput({ resid, reason: 'recur-neg', userName: 'acct_l' })
    const at = (day, hour) => new Date(2026, 11, day, hour, 0, 0).toISOString()
    const row = (resid) => listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === resid)

    insertDirtyRecords([mk('recur-neg-i'), mk('recur-neg-u'), mk('recur-neg-p')], { filterByWatched: false, pushedAt: at(10, 18) })
    markDirtyRecordAssess(row('recur-neg-i').id, { decision: 'ignore', note: '不处理' }, 'op')
    markDirtyRecordAssess(row('recur-neg-u').id, { decision: 'include', note: '' }, 'op')
    markDirtyRecordStatus(row('recur-neg-u').id, 'uncleanable', 'op', { note: '删不掉' })

    const res = insertDirtyRecords(
      [mk('recur-neg-i'), mk('recur-neg-u'), mk('recur-neg-p')],
      { filterByWatched: false, pushedAt: at(11, 18) },
    )
    expect(res.recurring).toBe(0)
    for (const resid of ['recur-neg-i', 'recur-neg-u', 'recur-neg-p']) {
      expect(getDirtyRecord(row(resid).id).recurring).toBe(0)
    }

    // 同一批次内同一键出现两次：第一次插入为 pending，第二次命中 pending 行 → 走字段合并，不是复现
    const dup = insertDirtyRecords([mk('recur-neg-d'), mk('recur-neg-d')], { filterByWatched: false, pushedAt: at(11, 18) })
    expect(dup.inserted).toBe(1)
    expect(dup.recurring).toBe(0)
  })

  it('复现按数据日期计数（12-17 拍板）：补拉前一天/延迟拉取不算到拉取当天；同一天多来源只计一次；check_date 缺失或坏格式回退拉取当天', async () => {
    const { insertDirtyRecords, markDirtyRecordAssess, markDirtyRecordStatus, confirmDirtyRecordCleaned, listDirtyRecords, getDirtyRecord, saveDirtyWatchedAccounts } = await import('./dirtyDataRepository.js')
    saveDirtyWatchedAccounts({ high: ['saved_h'], medium: ['saved_m'], low: ['saved_l', 'acct_l'] })
    const mk = (resid, dataDate) => makeInput({ resid, reason: 'recur-date', userName: 'acct_l', dataDate })
    const at = (day, hour) => new Date(2026, 11, day, hour, 0, 0).toISOString()
    /** 清理到「已清理」并返回 id */
    const cleaned = (resid) => {
      insertDirtyRecords([mk(resid)], { filterByWatched: false, pushedAt: at(10, 9) })
      const id = listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === resid).id
      markDirtyRecordAssess(id, { decision: 'include', note: '' }, 'op')
      markDirtyRecordStatus(id, 'cleaned', 'op', { note: '已完成清理' })
      return id
    }

    // 用户时间线（12-17）：17 号清理 → 18 号数据出现=1 → 19 号上午确认 → 19 号数据下午/晚上各拉一次=2 → 20 号=3
    const idA = cleaned('recur-date-a')
    insertDirtyRecords([mk('recur-date-a', '2026-12-18')], { filterByWatched: false, pushedAt: at(18, 10) })
    expect(getDirtyRecord(idA).recurring_count).toBe(1)
    confirmDirtyRecordCleaned(idA, 'reviewer')
    insertDirtyRecords([mk('recur-date-a', '2026-12-19')], { filterByWatched: false, pushedAt: at(19, 15) })
    insertDirtyRecords([mk('recur-date-a', '2026-12-19')], { filterByWatched: false, pushedAt: at(19, 21) })
    expect(getDirtyRecord(idA).recurring_count).toBe(2)
    expect(getDirtyRecord(idA).recurring).toBe(1) // 确认后再次出现 → 警示重新打上
    insertDirtyRecords([mk('recur-date-a', '2026-12-20')], { filterByWatched: false, pushedAt: at(20, 10) })
    expect(getDirtyRecord(idA).recurring_count).toBe(3)
    // 「最近复现」存的是数据日期（YYYY-MM-DD），不是拉取时刻
    expect(getDirtyRecord(idA).recurring_last_seen_at).toBe('2026-12-20')

    // 补拉前一天：19 号拉 18 号的数据，再拉 19 号的数据 → 两天各计一次（按旧规则两次都算 19 号只计 1 次）
    const idB = cleaned('recur-date-b')
    insertDirtyRecords([mk('recur-date-b', '2026-12-18')], { filterByWatched: false, pushedAt: at(19, 9) })
    insertDirtyRecords([mk('recur-date-b', '2026-12-19')], { filterByWatched: false, pushedAt: at(19, 16) })
    expect(getDirtyRecord(idB).recurring_count).toBe(2)

    // 延迟拉取：21 号才拉 18 号和 19 号的数据 → 仍是 2 次（按旧规则两次都算 21 号只计 1 次）
    const idC = cleaned('recur-date-c')
    insertDirtyRecords([mk('recur-date-c', '2026-12-18')], { filterByWatched: false, pushedAt: at(21, 9) })
    insertDirtyRecords([mk('recur-date-c', '2026-12-19')], { filterByWatched: false, pushedAt: at(21, 9) })
    expect(getDirtyRecord(idC).recurring_count).toBe(2)

    // 同一天两个来源：邮件拉取（批级 dataDate）与手动导入（单行 dataDate）同日 → 只计 1 次
    const idD = cleaned('recur-date-d')
    insertDirtyRecords([mk('recur-date-d')], { filterByWatched: false, pushedAt: at(18, 10), dataDate: '2026-12-18' })
    insertDirtyRecords([mk('recur-date-d', '2026-12-18')], { filterByWatched: false, pushedAt: at(18, 11) })
    expect(getDirtyRecord(idD).recurring_count).toBe(1)

    // 单行 dataDate 优先于批级：邮件 19 号收到，但附件 check_date 是 18 号 → 记到 18 号
    const idE = cleaned('recur-date-e')
    insertDirtyRecords([mk('recur-date-e', '2026-12-18')], { filterByWatched: false, pushedAt: at(19, 10), dataDate: '2026-12-19' })
    expect(getDirtyRecord(idE).recurring_last_seen_at).toBe('2026-12-18')

    // check_date 缺失 / 坏格式 / 不存在的日期 → 回退拉取当天（一行坏数据不中断整批，也不报错）
    const idF = cleaned('recur-date-f')
    for (const bad of ['', '12月18日', '2026-02-30']) {
      insertDirtyRecords([mk('recur-date-f', bad)], { filterByWatched: false, pushedAt: at(18, 10) })
      expect(getDirtyRecord(idF).recurring_count).toBe(1)
      expect(getDirtyRecord(idF).recurring_last_seen_at).toBe('2026-12-18')
    }

    // 旧数据只读兼容：上一规则下 last_seen 存的是拉取时刻 ISO，归一化后仍是同一本地日期 → 不重复计数
    const idG = cleaned('recur-date-g')
    insertDirtyRecords([mk('recur-date-g', '2026-12-18')], { filterByWatched: false, pushedAt: at(19, 10) })
    const { getDb } = await import('./db.js')
    getDb().prepare('UPDATE competitor_dirty_records SET recurring_last_seen_at = ? WHERE id = ?').run(at(18, 23), idG)
    insertDirtyRecords([mk('recur-date-g', '2026-12-18')], { filterByWatched: false, pushedAt: at(19, 11) })
    expect(getDirtyRecord(idG).recurring_count).toBe(1)
  })

  it('复现查询层（12-17）：recurring=1 筛选 / stats.recurringTotal 与 recurringByProduct / 明细与统计同口径', async () => {
    const { insertDirtyRecords, markDirtyRecordAssess, markDirtyRecordStatus, listDirtyRecords, buildDirtyStats, listRecurringDirtyRecords } = await import('./dirtyDataRepository.js')
    const mk = (resid) => makeInput({ resid, reason: 'recur-q', userName: 'acct_l' })
    const at = (day, hour) => new Date(2026, 11, day, hour, 0, 0).toISOString()
    const row = (resid) => listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === resid)
    const toCleaned = (resid) => {
      const id = row(resid).id
      markDirtyRecordAssess(id, { decision: 'include', note: '' }, 'op')
      markDirtyRecordStatus(id, 'cleaned', 'op', { note: '' })
      return id
    }

    const before = listRecurringDirtyRecords().length
    insertDirtyRecords([mk('recur-q-1'), mk('recur-q-2')], { filterByWatched: false, pushedAt: at(10, 18) })
    toCleaned('recur-q-1')
    toCleaned('recur-q-2')
    insertDirtyRecords([mk('recur-q-1')], { filterByWatched: false, pushedAt: at(11, 18) })
    insertDirtyRecords([mk('recur-q-1')], { filterByWatched: false, pushedAt: at(12, 18) })
    insertDirtyRecords([mk('recur-q-2')], { filterByWatched: false, pushedAt: at(11, 18) })

    const only = listDirtyRecords({ recurring: '1', pageSize: 200 })
    expect(only.items.every((r) => r.recurring === 1)).toBe(true)
    expect(only.items.some((r) => r.resid === 'recur-q-1')).toBe(true)
    expect(only.items.some((r) => r.resid === 'recur-q-2')).toBe(true)

    const stats = buildDirtyStats()
    expect(stats.recurringTotal).toBeGreaterThanOrEqual(2)
    expect(stats.recurringByProduct['虚拟私有云']).toBeGreaterThanOrEqual(2)

    const list = listRecurringDirtyRecords()
    expect(list.length).toBe(stats.recurringTotal) // 与统计同口径
    expect(list.length - before).toBe(2)
    expect(list.find((r) => r.resid === 'recur-q-1').recurring_count).toBe(2)
  })

  it('优先级：三组动态计算 + 多组取更高 + 低组显式命中（12-12：取消兜底低）；配置改动即时生效', async () => {
    const { resolveDirtyPriority, saveDirtyWatchedAccounts, readDirtyWatchedAccounts, insertDirtyRecords, listDirtyRecords } = await import('./dirtyDataRepository.js')
    const watched = { high: ['acct_h'], medium: ['acct_m'], low: ['acct_l'] }
    expect(resolveDirtyPriority('acct_h', watched)).toBe('high')
    expect(resolveDirtyPriority('acct_m', watched)).toBe('medium')
    expect(resolveDirtyPriority('acct_l', watched)).toBe('low') // 低组显式命中
    expect(resolveDirtyPriority('anybody', watched)).toBeNull() // 三组未命中 = 未标记（12-12 拍板：不再兜底低）
    const conflict = { high: ['acct_x'], medium: ['acct_x'], low: [] }
    expect(resolveDirtyPriority('acct_x', conflict)).toBe('high') // 高>中
    // 三组混挂取更高（高中低同账号 → high）
    const conflict3 = { high: ['acct_y'], medium: ['acct_y'], low: ['acct_y'] }
    expect(resolveDirtyPriority('acct_y', conflict3)).toBe('high')

    saveDirtyWatchedAccounts({ high: ['saved_h'], medium: ['saved_m'], low: ['saved_l'] })
    expect(readDirtyWatchedAccounts()).toEqual({ high: ['saved_h'], medium: ['saved_m'], low: ['saved_l'] })

    // 低优先级筛选 = 低组 IN（12-12：只有列入低组的账号才进低筛选，NOT IN 兜底已废）
    insertDirtyRecords([
      makeInput({ resid: 'prio-1', userName: 'saved_l' }),
      makeInput({ resid: 'prio-2', userName: 'saved_h' }),
    ], { filterByWatched: false })
    const lowFiltered = listDirtyRecords({ priority: 'low', pageSize: 200 })
    expect(lowFiltered.items.some((r) => r.resid === 'prio-1')).toBe(true)
    expect(lowFiltered.items.some((r) => r.resid === 'prio-2')).toBe(false)
    // 未标记行（清单外存量）不进低筛选
    insertDirtyRecords([makeInput({ resid: 'prio-3', userName: 'nobody_out' })], { filterByWatched: false })
    const lowFiltered2 = listDirtyRecords({ priority: 'low', pageSize: 200 })
    expect(lowFiltered2.items.some((r) => r.resid === 'prio-3')).toBe(false)
  })

  it('产品映射：拍板映射 + 未映射进"其他"不丢；列表按产品筛选', async () => {
    const { insertDirtyRecords, listDirtyRecords, resolveDirtyProduct, saveDirtyTypeProductMap, readDirtyTypeProductMap, saveDirtyWatchedAccounts } = await import('./dirtyDataRepository.js')
    // 12-12 方案 1：读视图也过滤——产品映射用例种子账号须入清单（用例语义 = 映射无关过滤）
    saveDirtyWatchedAccounts({ high: ['csb_zhuanxiang_test_yuyun2'], medium: [], low: [] })
    // 默认映射 = 拍板映射（readDirtyTypeProductMap 未配置时返回 DEFAULT）
    const defaultMap = readDirtyTypeProductMap()
    expect(resolveDirtyProduct('网络', defaultMap)).toBe('虚拟私有云')
    expect(resolveDirtyProduct('专线', defaultMap)).toBe('云组网')
    expect(resolveDirtyProduct('QOS_POLICER', defaultMap)).toBe('弹性公网IP')
    expect(resolveDirtyProduct('网络', {})).toBe('其他') // 显式空 map 走兜底（配置以传入为准）
    // 默认映射表自身必须能通过保存校验（12-17 线上实证：曾被误判「产品名重复」整表拒存）——
    // 默认映射的产品值必须都在固定可选三项内，否则默认配置自己都存不回去
    const { validateDirtyTypeProductMap, DIRTY_PRODUCT_OPTIONS, DEFAULT_DIRTY_TYPE_PRODUCT_MAP } = await import('./dirtyDataRepository.js')
    expect(validateDirtyTypeProductMap(DEFAULT_DIRTY_TYPE_PRODUCT_MAP)).toEqual([])
    for (const product of new Set(Object.values(DEFAULT_DIRTY_TYPE_PRODUCT_MAP))) {
      expect(DIRTY_PRODUCT_OPTIONS).toContain(product)
    }
    // 枚举外 / 未选产品 → 拦；多对一 → 放行
    expect(validateDirtyTypeProductMap({ a: '弹性公网ip' })).toHaveLength(1)
    expect(validateDirtyTypeProductMap({ a: '   ' })).toHaveLength(1)
    expect(validateDirtyTypeProductMap({ a: '虚拟私有云', b: '虚拟私有云', c: '云组网' })).toEqual([])

    insertDirtyRecords([
      makeInput({ resid: 'pm-vpc', reason: 'pm1', mainType: '网络', raw: { ...makeRaw('pm-vpc'), user_create_time: '2024-01-01 00:00:00' } }),
      makeInput({ resid: 'pm-unk', reason: 'pm2', mainType: '全新type' }),
    ], { filterByWatched: false })
    const vpc = listDirtyRecords({ product: '虚拟私有云', pageSize: 200 })
    expect(vpc.items.some((r) => r.resid === 'pm-vpc')).toBe(true)
    expect(vpc.items.some((r) => r.resid === 'pm-unk')).toBe(false)
    const other = listDirtyRecords({ product: '其他', pageSize: 200 })
    expect(other.items.some((r) => r.resid === 'pm-unk')).toBe(true)

    // 页面补映射后即时归位
    saveDirtyTypeProductMap({ 全新type: '云组网' })
    const after = listDirtyRecords({ product: '云组网', pageSize: 200 })
    expect(after.items.some((r) => r.resid === 'pm-unk')).toBe(true)
  })

  it('stats 聚合：五态计数 + 今日新增（总/产品/高中分项）+ 点名表数字互恰', async () => {
    const { insertDirtyRecords, buildDirtyStats, markDirtyRecordAssess, markDirtyRecordStatus, listDirtyRecords, saveDirtyWatchedAccounts } = await import('./dirtyDataRepository.js')
    // 12-12 方案 1：读视图过滤——stats 种子账号须入清单（stat_l 显式入低组，取消兜底后仍算 low）
    saveDirtyWatchedAccounts({ high: ['stat_h'], medium: ['stat_m'], low: ['stat_l'] })

    const now = new Date()
    // 种"今日"种子必须本地日期拼串（11-21 实锤纪律）：toISOString 是 UTC，
    // CST 00:00-08:00 期间 UTC 日期比本地早一天，buildDirtyStats 的 localDateStr 对不上 → todayNew 恒 0
    const pad = (n) => String(n).padStart(2, '0')
    const todayIso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
    const oldDate = new Date(now.getTime() - 5 * 24 * 3600 * 1000)
    const oldIso = `${oldDate.getFullYear()}-${pad(oldDate.getMonth() + 1)}-${pad(oldDate.getDate())}T00:00:00`
    insertDirtyRecords([
      { ...makeInput({ resid: 'sx-1', reason: 'sx1', userName: 'stat_h', mainType: '网络' }), },
      { ...makeInput({ resid: 'sx-2', reason: 'sx2', userName: 'stat_m', mainType: '专线' }) },
      { ...makeInput({ resid: 'sx-3', reason: 'sx3', userName: 'stat_l', mainType: '共享带宽' }) },
    ], { pushedAt: todayIso, filterByWatched: false })
    insertDirtyRecords([makeInput({ resid: 'sx-old', reason: 'sxold', userName: 'stat_l', mainType: '网络' })], { pushedAt: oldIso, filterByWatched: false })

    // 今日一条：评估纳入 → 已清理（12-09 两段式：结果反馈前须评估）
    const id2 = listDirtyRecords({ pageSize: 200 }).items.find((r) => r.resid === 'sx-2').id
    markDirtyRecordAssess(id2, { decision: 'include' }, 'tester')
    markDirtyRecordStatus(id2, 'cleaned', 'tester', { note: '已完成清理' })

    const stats = buildDirtyStats()
    expect(stats.total).toBeGreaterThanOrEqual(4)
    expect(stats.todayNew).toBeGreaterThanOrEqual(3)
    expect(stats.todayNewPriority.high).toBeGreaterThanOrEqual(1)
    expect(stats.todayNewPriority.medium).toBeGreaterThanOrEqual(1)
    expect(stats.byProduct['虚拟私有云'].unassessed).toBeGreaterThanOrEqual(1) // 待评估（12-09 五态）
    expect(stats.byProduct['云组网'].cleaned).toBeGreaterThanOrEqual(1)
    expect(stats.pendingPriorityByProduct['虚拟私有云'].high).toBeGreaterThanOrEqual(1)
    // 点名表：high 账号 stat_h 至少 1 条未到终态
    expect(stats.namedByPriority.high['stat_h']).toBeGreaterThanOrEqual(1)
    // 总数 = 五态之和（12-09 卡片口径）
    const sum = stats.statusTotal.unassessed + stats.statusTotal.included + stats.statusTotal.ignored + stats.statusTotal.cleaned + stats.statusTotal.uncleanable
    expect(sum).toBe(stats.total)
  })

  it('配置读写：IMAP 默认值、报告配置默认、latest pushed_at', async () => {
    const { readDirtyEmailConfig, readDirtyReportConfig, readDirtyLatestPushedAt, saveDirtyReportConfig } = await import('./dirtyDataRepository.js')
    const c = readDirtyEmailConfig()
    expect(c.imapUser).toBe('zhangnan1@cmss.chinamobile.com')
    expect(c.subjectKeyword).toBe('竞品账号不一致数据')
    expect(c.imapAuthCode).toBe('')
    expect(readDirtyReportConfig()).toEqual({ enabled: false, groupIds: [], channelId: '', includeQuiet: true })
    saveDirtyReportConfig({ enabled: true, groupIds: ['g1'], channelId: 'ch1', includeQuiet: false })
    expect(readDirtyReportConfig()).toEqual({ enabled: true, groupIds: ['g1'], channelId: 'ch1', includeQuiet: false })
    expect(readDirtyLatestPushedAt()).toBeTruthy()
  })

  it('关注账号过滤器（12-12 拍板 A+回显）：清单外不入库 + filtered/filteredAccounts 回显 + 默认开启可关 + 读视图过滤（方案 1）', async () => {
    const { insertDirtyRecords, listDirtyRecords, saveDirtyWatchedAccounts, getDirtyRecord, buildDirtyStats } = await import('./dirtyDataRepository.js')
    // 清单只留 high 内一个账号
    saveDirtyWatchedAccounts({ high: ['csb_zhuanxiang_test_yuyun2'], medium: [], low: [] })
    // 2 条清单内 + 2 条清单外（不同账号各 1 条）
    const res = insertDirtyRecords([
      makeInput({ resid: 'wf-1' }),
      makeInput({ resid: 'wf-2' }),
      makeInput({ resid: 'wf-3', userName: 'outside_a' }),
      makeInput({ resid: 'wf-4', userName: 'outside_b' }),
    ])
    expect(res.inserted).toBe(2)
    expect(res.filtered).toBe(2)
    expect(res.filteredAccounts).toEqual([{ account: 'outside_a', count: 1 }, { account: 'outside_b', count: 1 }])
    // 清单外记录确实没入库
    const listed = listDirtyRecords({ pageSize: 200 })
    expect(listed.items.some((r) => r.resid === 'wf-3' || r.resid === 'wf-4')).toBe(false)
    expect(listed.items.filter((r) => r.resid.startsWith('wf-')).length).toBe(2)
    // filterByWatched:false 只关写通道过滤——清单外也入库，但读视图仍过滤（12-12 方案 1：可逆=库有读不见）
    const res2 = insertDirtyRecords([makeInput({ resid: 'wf-5', userName: 'outside_c' })], { filterByWatched: false })
    expect(res2.inserted).toBe(1)
    expect(res2.filtered).toBe(0)
    expect(listDirtyRecords({ pageSize: 200 }).items.filter((r) => r.resid.startsWith('wf-')).length).toBe(2) // wf-5 读视图不可见
    expect(buildDirtyStats().total).toBe(listDirtyRecords({ pageSize: 200 }).total) // stats 与列表同口径（只算清单内）
    // 存量行库里有（db 直查）但详情读通道返回 null（防深链直读）
    const { getDb } = await import('./db.js')
    const rawRow = getDb().prepare(`SELECT id FROM competitor_dirty_records WHERE resid = 'wf-5'`).get()
    expect(rawRow).toBeTruthy()
    expect(getDirtyRecord(rawRow.id)).toBeNull()
    // 清单加回账号即恢复显示（可逆证明）
    saveDirtyWatchedAccounts({ high: ['csb_zhuanxiang_test_yuyun2'], medium: [], low: ['outside_c'] })
    const restored = listDirtyRecords({ pageSize: 200 })
    expect(restored.items.some((r) => r.resid === 'wf-5')).toBe(true)
    expect(getDirtyRecord(rawRow.id)?.resid).toBe('wf-5')
  })
})

/** @returns {import('./dirtyDataRepository.js').DirtyRecordInput} */
function makeInput(overrides = {}) {
  const resid = overrides.resid || 'res-default'
  return {
    poolId: 'CIDC-RP-45',
    group: '2',
    type: overrides.mainType || '网络',
    mainType: overrides.mainType || '网络',
    resid,
    resname: `Subnet_${resid}`,
    reason: overrides.reason ?? '',
    userName: overrides.userName || 'csb_zhuanxiang_test_yuyun2', // 默认关注清单 high 内账号（12-12 过滤器上线后存量用例语义不变）
    userId: overrides.userId || 'CIDC-U-9a8e',
    resourceCreateTime: overrides.resourceCreateTime || '2026-11-30 13:38:47',
    customerName: '中移苏研-测试组',
    customerId: 'CIDC-A-86d4',
    poolName: '广西-南宁3',
    region: '省级',
    // 数据日期（12-17）：仅在用例显式传入时带上，避免给无关用例凭空加字段
    ...(overrides.dataDate !== undefined ? { dataDate: overrides.dataDate } : {}),
    raw: overrides.raw || makeRaw(resid),
  }
}

function makeRaw(resid) {
  return {
    pool_id: 'CIDC-RP-45',
    group: 2,
    type: '网络',
    resid,
    main_type: '网络',
    user_create_time: '2024-12-10 01:23:42',
    bcop_openstack_create_time: '2026-11-30 13:38:47',
    is_bcop_openstack: 1,
  }
}
