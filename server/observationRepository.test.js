import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-obs-repo-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-observation-repo'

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

describe.skipIf(!sqliteAvailable)('observationRepository', () => {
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
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  async function repo() {
    return (await import('./observationRepository.js')).observationRepository
  }

  it('putIssue creates issue with first link and refreshes aggregates', async () => {
    const { getDb } = await import('./db.js')
    // 聚合口径取关联记录的 import_month（2026-12-17/19）：夹具须有 records 行，否则首末出现为空
    getDb()
      .prepare(
        'INSERT OR REPLACE INTO records (id, payload, import_month, data_source_type, ticket_id) VALUES (?, ?, ?, ?, ?)',
      )
      .run('rec-001', JSON.stringify({ id: 'rec-001' }), '2026-05', 'complaint_ticket', 'T101')
    const r = await repo()
    const issue = r.putIssue(
      {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '退订入口难找',
        summary: '控制台找不到退订/取消入口，列表超50条翻不到',
        keywords: ['退订', '取消入口'],
      },
      {
        firstLink: {
          recordId: 'rec-001',
          recordDataSource: 'complaint_ticket',
          ticketId: 'T101',
        },
        actor: { userId: 'u1', username: 'alice' },
      },
    )
    expect(issue.id).toBeTruthy()
    expect(issue.status).toBe('watching')
    expect(issue.occurrenceCount).toBe(1)
    // 首末出现均取关联记录数据月份（不是关联时刻）
    expect(issue.firstSeenAt).toBe('2026-05')
    expect(issue.lastSeenAt).toBe('2026-05')
    expect(issue.payload?.keywords).toEqual(['退订', '取消入口'])

    const links = r.listLinksByIssue(issue.id)
    expect(links).toHaveLength(1)
    expect(links[0].linkStatus).toBe('confirmed')
    expect(links[0].linkSource).toBe('manual')
  })

  it('putIssue rejects invalid input with OBSERVATION_VALIDATION', async () => {
    const r = await repo()
    expect(() =>
      r.putIssue({ productKey: 'EIP', productName: 'x', title: '', summary: '' }),
    ).toThrowError(/不能为空/)
  })

  it('putLink upsert priority matrix: manual confirmed upgrades pending; auto never overrides manual', async () => {
    const r = await repo()
    const issue = r.putIssue({
      productKey: 'EIP',
      productName: '弹性公网IP',
      title: '转发表加载慢',
      summary: '转发表超过100条时控制台加载超过10秒',
    })
    const { buildObservationLinkFromInput } = await import(
      '../src/domain/observationIssue.js'
    )

    // 自动建议写入 pending
    const autoPending = buildObservationLinkFromInput({
      issueId: issue.id,
      recordId: 'rec-100',
      recordDataSource: 'complaint_ticket',
      linkStatus: 'pending_suggest',
      linkSource: 'auto_match',
      matchConfidence: 'medium',
      matchReason: '两者均为列表规模大时加载慢',
      matchedExcerpt: '转发表加载慢',
    })
    expect(autoPending.errors).toHaveLength(0)
    const created = r.putLink(autoPending.link)
    expect(created.action).toBe('created')

    // 再次自动建议：pending 已存在 → 升级更新而非重复
    const autoAgain = buildObservationLinkFromInput({
      issueId: issue.id,
      recordId: 'rec-100',
      recordDataSource: 'complaint_ticket',
      linkStatus: 'pending_suggest',
      linkSource: 'auto_match',
      matchConfidence: 'high',
      matchReason: 'reason v2',
    })
    const updated = r.putLink(autoAgain.link)
    expect(updated.action).toBe('upgraded')
    expect(updated.link?.matchConfidence).toBe('high')
    expect(r.listLinksByIssue(issue.id)).toHaveLength(1)

    // 人工 confirm 覆盖 pending
    const manualConfirm = buildObservationLinkFromInput({
      issueId: issue.id,
      recordId: 'rec-100',
      recordDataSource: 'complaint_ticket',
      linkStatus: 'confirmed',
      linkSource: 'manual',
    })
    const upgraded = r.putLink(manualConfirm.link, { actor: { userId: 'u1', username: 'alice' } })
    expect(upgraded.action).toBe('upgraded')
    expect(upgraded.link?.linkStatus).toBe('confirmed')
    expect(issue ? r.getIssue(issue.id)?.occurrenceCount : 0).toBe(1)

    // 自动建议撞已 confirmed → 跳过
    const autoVsConfirmed = buildObservationLinkFromInput({
      issueId: issue.id,
      recordId: 'rec-100',
      recordDataSource: 'complaint_ticket',
      linkStatus: 'pending_suggest',
      linkSource: 'auto_match',
      matchConfidence: 'high',
    })
    const skipped = r.putLink(autoVsConfirmed.link)
    expect(skipped.action).toBe('skipped_conflict')
  })

  it('reviewSuggestion confirm / dismiss / new_issue all work', async () => {
    const r = await repo()
    const issue = r.putIssue({
      productKey: 'VPC',
      productName: '虚拟私有云',
      title: '子网删除失败',
      summary: '存在关联资源时删除报错但提示不清',
    })
    const { buildObservationLinkFromInput } = await import(
      '../src/domain/observationIssue.js'
    )
    const mkLink = (recordId) =>
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId,
        recordDataSource: 'complaint_ticket',
        linkStatus: 'pending_suggest',
        linkSource: 'auto_match',
        matchConfidence: 'medium',
        matchReason: '测试建议',
      })
    const s1 = r.putLink(mkLink('rec-201').link).link
    const s2 = r.putLink(mkLink('rec-202').link).link
    const s3 = r.putLink(mkLink('rec-203').link).link

    // confirm
    const confirmed = r.reviewSuggestion(s1.id, 'confirm', { actor: { username: 'bob' } })
    expect(confirmed.action).toBe('confirmed')
    expect(confirmed.link.linkStatus).toBe('confirmed')
    expect(r.getIssue(issue.id)?.occurrenceCount).toBe(1)

    // dismiss
    const dismissed = r.reviewSuggestion(s2.id, 'dismiss', { actor: { username: 'bob' } })
    expect(dismissed.action).toBe('dismissed')
    expect(dismissed.link.linkStatus).toBe('dismissed')

    // dismissed 组合的自动建议不再产生：人工否决是终态，矩阵按"自动不覆盖人工"拦截
    const reSuggest = r.putLink(mkLink('rec-202').link)
    expect(reSuggest.action).toBe('skipped_auto_vs_manual')

    // dismissed 组合人工可推翻（S3）
    const manualOverturn = buildObservationLinkFromInput({
      issueId: issue.id,
      recordId: 'rec-202',
      recordDataSource: 'complaint_ticket',
      linkStatus: 'confirmed',
      linkSource: 'manual',
    })
    const overturn = r.putLink(manualOverturn.link, { overrideDismissed: true })
    expect(overturn.action).toBe('upgraded')

    // new_issue
    const newIssueResult = r.reviewSuggestion(
      s3.id,
      'new_issue',
      {
        newIssue: {
          title: '全新问题',
          summary: '与已有留观问题不同',
          productKey: 'VPC',
          productName: '虚拟私有云',
        },
        actor: { username: 'bob' },
      },
    )
    expect(newIssueResult.action).toBe('new_issue')
    expect(newIssueResult.issue.id).not.toBe(issue.id)
    expect(newIssueResult.issue.occurrenceCount).toBe(1)
    expect(r.getLink(s3.id)?.linkStatus).toBe('dismissed')
  })

  it('reviewSuggestion rejects already-reviewed suggestion', async () => {
    const r = await repo()
    const issue = r.putIssue({
      productKey: 'VPC',
      productName: '虚拟私有云',
      title: '重复复核测试',
      summary: '重复复核测试问题描述',
    })
    const { buildObservationLinkFromInput } = await import(
      '../src/domain/observationIssue.js'
    )
    const s = r.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'rec-301',
        recordDataSource: 'complaint_ticket',
        linkStatus: 'pending_suggest',
        linkSource: 'auto_match',
        matchConfidence: 'low',
      }).link,
    ).link
    r.reviewSuggestion(s.id, 'dismiss', { actor: { username: 'bob' } })
    expect(() => r.reviewSuggestion(s.id, 'confirm')).toThrowError(/已被处理/)
  })

  it('deleteLink refreshes aggregates; deleteIssue cascades links explicitly', async () => {
    const r = await repo()
    const issue = r.putIssue({
      productKey: 'EIP',
      productName: '弹性公网IP',
      title: '级联删除测试',
      summary: '级联删除测试问题描述',
    })
    const { buildObservationLinkFromInput } = await import(
      '../src/domain/observationIssue.js'
    )
    r.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'rec-401',
        recordDataSource: 'complaint_ticket',
        linkStatus: 'confirmed',
        linkSource: 'manual',
      }).link,
    )
    r.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'rec-402',
        recordDataSource: 'post_use_rating',
        linkStatus: 'confirmed',
        linkSource: 'manual',
      }).link,
    )
    expect(r.getIssue(issue.id)?.occurrenceCount).toBe(2)

    const links = r.listLinksByIssue(issue.id)
    r.deleteLink(links[0].id)
    expect(r.getIssue(issue.id)?.occurrenceCount).toBe(1)

    const { linksDeleted } = r.deleteIssue(issue.id)
    expect(linksDeleted).toBe(1)
    expect(r.getIssue(issue.id)).toBeNull()
    expect(r.listLinksByIssue(issue.id)).toHaveLength(0)
    expect(() => r.deleteIssue(issue.id)).toThrowError(/不存在/)
  })

  it('listIssues filters by sourceMix and keyword; returns ticket/rating counts', async () => {
    const r = await repo()
    const issue = r.putIssue({
      productKey: 'SLB',
      productName: '弹性负载均衡',
      title: '证书替换失败',
      summary: '控制台替换证书按钮报错',
    })
    const { buildObservationLinkFromInput } = await import(
      '../src/domain/observationIssue.js'
    )
    r.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'rec-501',
        recordDataSource: 'complaint_ticket',
        linkStatus: 'confirmed',
        linkSource: 'manual',
      }).link,
    )
    r.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'rec-502',
        recordDataSource: 'post_use_rating',
        linkStatus: 'confirmed',
        linkSource: 'manual',
      }).link,
    )

    const all = r.listIssues({ productKey: 'SLB' })
    expect(all.total).toBe(1)
    expect(all.issues[0].ticketCount).toBe(1)
    expect(all.issues[0].ratingCount).toBe(1)
    expect(all.issues[0].occurrenceCount).toBe(2)

    const ratingOnly = r.listIssues({ sourceMix: 'rating_only' })
    expect(ratingOnly.total).toBe(0)
    const hasTicket = r.listIssues({ sourceMix: 'has_ticket' })
    expect(hasTicket.total).toBeGreaterThanOrEqual(1)

    // 搜索词同时匹配 标题 / 描述 / 关键词（2026-12-18 用户确认口径）。
    // 这条 issue 没有 keywords，只靠 标题「证书替换失败」/ 描述「控制台替换证书按钮报错」命中
    const kw = r.listIssues({ keyword: '证书' })
    expect(kw.total).toBe(1)
    expect(kw.issues[0].id).toBe(issue.id)
    // 描述匹配：「控制台」只出现在描述里
    const bySummary = r.listIssues({ keyword: '控制台' })
    expect(bySummary.issues.map((i) => i.id)).toContain(issue.id)
  })

  it('pendingCount returns breakdown by confidence', async () => {
    const r = await repo()
    const issue = r.putIssue({
      productKey: 'SLB',
      productName: '弹性负载均衡',
      title: 'pendingCount测试',
      summary: 'pendingCount测试描述',
    })
    const { buildObservationLinkFromInput } = await import(
      '../src/domain/observationIssue.js'
    )
    const before = r.pendingCount()
    r.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'rec-601',
        recordDataSource: 'complaint_ticket',
        linkStatus: 'pending_suggest',
        linkSource: 'auto_match',
        matchConfidence: 'high',
      }).link,
    )
    r.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'rec-602',
        recordDataSource: 'complaint_ticket',
        linkStatus: 'pending_suggest',
        linkSource: 'auto_anchor',
        matchConfidence: 'medium',
      }).link,
    )
    const after = r.pendingCount()
    expect(after.total - before.total).toBe(2)
    expect(after.high - before.high).toBe(1)
    expect(after.medium - before.medium).toBe(1)
  })

  it('searchRecordsForAttach finds by ticketId and prefers same product', async () => {
    const r = await repo()
    // 插入测试记录
    const { getDb } = await import('./db.js')
    const db = getDb()
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO records (id, payload, import_month, data_source_type, tenant_id, import_batch_id, ticket_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'rec-search-1',
      JSON.stringify({
        id: 'rec-search-1',
        ticketId: 'T-SEARCH-1',
        product: '弹性公网IP',
        productKey: 'EIP',
        dataSourceType: 'complaint_ticket',
        painPoint: '退订入口找不到',
        createdAt: '2026-10-01',
      }),
      '2026-10',
      'complaint_ticket',
      'local',
      '',
      'T-SEARCH-1',
    )
    db.prepare(
      `INSERT INTO records (id, payload, import_month, data_source_type, tenant_id, import_batch_id, ticket_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'rec-search-2',
      JSON.stringify({
        id: 'rec-search-2',
        ticketId: 'T-SEARCH-2',
        product: '虚拟私有云',
        productKey: 'VPC',
        dataSourceType: 'post_use_rating',
        commentText: '退订太麻烦了想退退不了',
        createdAt: '2026-10-02',
      }),
      '2026-10',
      'post_use_rating',
      'local',
      '',
      'T-SEARCH-2',
    )

    const byTicket = r.searchRecordsForAttach({ query: 'T-SEARCH-1' })
    expect(byTicket).toHaveLength(1)
    expect(byTicket[0].recordId).toBe('rec-search-1')

    const byText = r.searchRecordsForAttach({ query: '退订', productKey: 'EIP' })
    expect(byText.length).toBe(2)
    expect(byText[0].sameProduct).toBe(true)
  })

  it('updateIssue adds, edits and removes keywords (2026-12-17 关键词增删改)', async () => {
    const r = await repo()
    const issue = r.putIssue({
      productKey: 'EIP',
      productName: '弹性公网IP',
      title: '关键词增删改测试',
      summary: '关键词增删改测试描述',
    })
    expect(r.getIssue(issue.id)?.payload?.keywords).toBeUndefined()

    // 增
    r.updateIssue(issue.id, { keywords: ['退订', '取消入口'] })
    expect(r.getIssue(issue.id)?.payload?.keywords).toEqual(['退订', '取消入口'])

    // 改（替换）
    r.updateIssue(issue.id, { keywords: ['退订入口', '取消入口'] })
    expect(r.getIssue(issue.id)?.payload?.keywords).toEqual(['退订入口', '取消入口'])

    // 只改备注不碰关键词 → 关键词保持
    r.updateIssue(issue.id, { notes: '只改备注' })
    expect(r.getIssue(issue.id)?.payload?.keywords).toEqual(['退订入口', '取消入口'])
    expect(r.getIssue(issue.id)?.payload?.notes).toBe('只改备注')

    // 删（清空）：normalizeObservationPayload 对数组形态保留空数组（非 undefined），
    // 前端消费统一走 `(payload.keywords || [])`，两种形态等价
    r.updateIssue(issue.id, { keywords: [] })
    expect(r.getIssue(issue.id)?.payload?.keywords).toEqual([])

    // 其他字段不受关键词编辑影响
    expect(r.getIssue(issue.id)?.title).toBe('关键词增删改测试')
    expect(r.getIssue(issue.id)?.status).toBe('watching')
  })

  it('listIssues keyword filter is fuzzy over payload.keywords (2026-12-17 拍板)', async () => {
    const r = await repo()
    const mk = (title, keywords) =>
      r.putIssue({
        productKey: 'VPC',
        productName: '虚拟私有云',
        title,
        summary: `${title}的描述`,
        keywords,
      })
    const kwIssue = mk('子网删除报错', ['退订入口', '取消'])
    const byTitleIssue = mk('路由表加载缓慢', ['限速排障'])

    // 「取消」只出现在关键词里，标题/描述都不含 → 只有模糊匹配关键词才能命中。
    // 同文件前序用例建过 ['退订', '取消入口']，也会被模糊命中——断言用包含而非全等，
    // 不依赖库内只有本用例的数据（规则 11：构造类测试不假设全库状态）
    const byKeywordOnly = r.listIssues({ keyword: '取消' })
    expect(byKeywordOnly.issues.map((i) => i.id)).toContain(kwIssue.id)

    // 模糊：搜「退订」命中关键词「退订入口」
    const fuzzy = r.listIssues({ keyword: '退订' })
    expect(fuzzy.issues.map((i) => i.id)).toContain(kwIssue.id)

    // 标题/描述同样参与匹配（2026-12-18 用户确认口径：三处匹配，12-17 曾改为只搜关键词后撤回）：
    // 「路由表」只出现在标题/描述里、不在任何关键词里 → 照样命中
    const byTitle = r.listIssues({ keyword: '路由表' })
    expect(byTitle.issues.map((i) => i.id)).toEqual([byTitleIssue.id])
    expect(byTitle.issues[0].title).toBe('路由表加载缓慢')
    // 按它的关键词搜也命中（关键词「限速排障」是本用例独有的词，不会撞上其他用例的标题/描述）
    const byItsKeyword = r.listIssues({ keyword: '限速排障' })
    expect(byItsKeyword.issues.map((i) => i.id)).toEqual([byTitleIssue.id])

    // payload 无 keywords 键的存量数据不报错（json_each 对不存在的路径返回空集）；
    // 它没有关键词，靠标题仍能搜到
    const legacy = r.putIssue({
      productKey: 'VPC',
      productName: '虚拟私有云',
      title: '存量无关键词数据',
      summary: '存量无关键词数据描述',
    })
    expect(r.getIssue(legacy.id)?.payload?.keywords).toBeUndefined()
    const all = r.listIssues({ keyword: '存量' })
    expect(all.issues.map((i) => i.id)).toEqual([legacy.id])
  })

  it('listLinksByRecord carries issueTitle / issueSummary for drawer display (2026-12-17)', async () => {
    const r = await repo()
    const issue = r.putIssue({
      productKey: 'EIP',
      productName: '弹性公网IP',
      title: '抽屉显示标题测试',
      summary: '抽屉显示描述测试：控制台找不到退订入口',
    })
    const { buildObservationLinkFromInput } = await import(
      '../src/domain/observationIssue.js'
    )
    // 人工关联的 link matched_excerpt 恒空——抽屉此前只能显示 hash
    const link = r.putLink(
      buildObservationLinkFromInput({
        issueId: issue.id,
        recordId: 'rec-drawer-1',
        recordDataSource: 'complaint_ticket',
        linkStatus: 'confirmed',
        linkSource: 'manual',
      }).link,
    ).link
    expect(link.matchedExcerpt).toBe('')

    const rows = r.listLinksByRecord('rec-drawer-1')
    expect(rows).toHaveLength(1)
    expect(rows[0].issueTitle).toBe('抽屉显示标题测试')
    expect(rows[0].issueSummary).toBe('抽屉显示描述测试：控制台找不到退订入口')
    expect(rows[0].id).toBe(link.id)
  })

  // 2026-12-17 口径变更：最近出现 = 关联记录的最近数据周期（records.import_month，YYYY-MM），
  // 不再是关联动作发生时刻（link.created_at）。
  // 2026-12-19 二次拍板：首次出现同口径——关联记录的**最早**数据周期（此前仍为关联时刻，
  // 与「最近出现」口径不一致：同一问题两个时间列一个按数据月份、一个按操作时间）。
  it('lastSeenAt / firstSeenAt 取关联记录最近 / 最早数据周期；解除后回落', async () => {
    const { getDb } = await import('./db.js')
    const db = getDb()
    const ins = db.prepare(
      'INSERT OR REPLACE INTO records (id, payload, import_month, data_source_type, ticket_id) VALUES (?, ?, ?, ?, ?)',
    )
    ins.run('rec-m-mar', JSON.stringify({ id: 'rec-m-mar' }), '2026-03', 'complaint_ticket', 'TM3')
    ins.run('rec-m-jul', JSON.stringify({ id: 'rec-m-jul' }), '2026-07', 'complaint_ticket', 'TM7')
    ins.run('rec-m-aug', JSON.stringify({ id: 'rec-m-aug' }), '2026-08', 'complaint_ticket', 'TM8')

    const r = await repo()
    const issue = r.putIssue(
      {
        productKey: 'EIP',
        productName: '弹性公网IP',
        title: '最近出现口径测试',
        summary: '最近出现口径测试',
      },
      { firstLink: { recordId: 'rec-m-mar', recordDataSource: 'complaint_ticket', ticketId: 'TM3' } },
    )
    // 仅 1 条 3 月记录 → 2026-03（不是关联时刻的 ISO 串）；首次出现同为最早数据周期
    expect(issue.lastSeenAt).toBe('2026-03')
    expect(issue.firstSeenAt).toBe('2026-03')

    const { buildObservationLinkFromInput } = await import('../src/domain/observationIssue.js')
    const mkLink = (recordId, ticketId) =>
      r.putLink(
        buildObservationLinkFromInput({
          issueId: issue.id,
          recordId,
          recordDataSource: 'complaint_ticket',
          ticketId,
          linkStatus: 'confirmed',
          linkSource: 'manual',
        }).link,
        {},
      ).link

    // 挂上 7 月、8 月 → 最近取最大 2026-08，首次仍是最早 2026-03
    const jul = mkLink('rec-m-jul', 'TM7')
    mkLink('rec-m-aug', 'TM8')
    expect(r.getIssue(issue.id).lastSeenAt).toBe('2026-08')
    expect(r.getIssue(issue.id).firstSeenAt).toBe('2026-03')

    // 解除 8 月那条 → 最近回落到 2026-07，首次不变
    r.deleteLink(r.listLinksByIssue(issue.id).find((l) => l.recordId === 'rec-m-aug').id)
    expect(r.getIssue(issue.id).lastSeenAt).toBe('2026-07')
    expect(r.getIssue(issue.id).firstSeenAt).toBe('2026-03')

    // 解除 3 月那条（最早）→ 首次回落到 2026-07
    r.deleteLink(r.listLinksByIssue(issue.id).find((l) => l.recordId === 'rec-m-mar').id)
    expect(r.getIssue(issue.id).firstSeenAt).toBe('2026-07')

    // 全部解除 → 两列都置空，不造假
    r.deleteLink(jul.id)
    expect(r.getIssue(issue.id).lastSeenAt).toBe('')
    expect(r.getIssue(issue.id).firstSeenAt).toBe('')
  })
})
