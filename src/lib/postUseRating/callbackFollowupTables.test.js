import fs from 'node:fs'
import * as XLSX from 'xlsx'
import { describe, expect, it } from 'vitest'
import {
  buildCallbackNonTenFollowupFeedback,
  buildFollowupTableExportRows,
  buildFollowupTableWorkbook,
  buildQuestionnaireFollowupFeedback,
  buildSourceDetailSheets,
  buildSourceDetailSheetsForRows,
  collectFollowupExportRows,
  mergeFollowupEntries,
  toCallbackNonTenFollowupRow,
  toJiraArchivePayload,
  toQuestionnaireFollowupRow,
} from './callbackFollowupTables.js'

describe('callbackFollowupTables', () => {
  it('joins questionnaire score breakdown and feedback reasons into 客户反馈', () => {
    const item = {
      importMonths: ['2026-06'],
      customerName: '中国铁塔',
      customerCode: 'C1',
      productName: '弹性公网IP',
      scoreBreakdown: '旧问卷*6分*1次',
      feedbackReasonSummary: '功能有缺失（1）',
    }
    expect(buildQuestionnaireFollowupFeedback(item)).toBe(
      '7分以下分布：旧问卷*6分*1次；反馈原因：功能有缺失（1）',
    )
    expect(toQuestionnaireFollowupRow(item)).toMatchObject({
      itemKey: 'q:C1:弹性公网IP:2026-06',
      sourceType: 'questionnaire',
      数据月份: '2026-06',
      客户反馈: '7分以下分布：旧问卷*6分*1次；反馈原因：功能有缺失（1）',
    })
  })

  it('2026-11-06 方案B：问卷类 itemKey 带月份段——跨月勾选/归档按月独立，多月份并集排序 join', () => {
    // 单月
    expect(toQuestionnaireFollowupRow({
      importMonths: ['2026-08'],
      customerName: '客户X',
      customerCode: 'C9',
      productName: '共享带宽',
    }).itemKey).toBe('q:C9:共享带宽:2026-08')
    // 多月并集（不拆行拍板）：排序后 | join
    expect(toQuestionnaireFollowupRow({
      importMonths: ['2026-08', '2026-07'],
      customerName: '客户X',
      customerCode: 'C9',
      productName: '共享带宽',
    }).itemKey).toBe('q:C9:共享带宽:2026-07|2026-08')
    // 同客户同产品不同月 → 键不同（8 月勾选不影响 9 月行）
    const aug = toQuestionnaireFollowupRow({ importMonths: ['2026-08'], customerName: '客户X', customerCode: 'C9', productName: '共享带宽' })
    const sep = toQuestionnaireFollowupRow({ importMonths: ['2026-09'], customerName: '客户X', customerCode: 'C9', productName: '共享带宽' })
    expect(aug.itemKey).not.toBe(sep.itemKey)
    // decisions 按 8 月键勾选 → 9 月键的条目不受影响（跨月串扰修复的核心断言）
    const decisions = new Map([[aug.itemKey, { needCustomerVisit: true, needInternalTrace: true }]])
    const rows = collectFollowupExportRows([sep], [], decisions, 'needInternalTrace')
    expect(rows).toHaveLength(0)
    // 无客户编码时用客户名兜底段
    expect(toQuestionnaireFollowupRow({ importMonths: ['2026-08'], customerName: '匿名客户', productName: '云主机' }).itemKey).toBe('q:匿名客户:云主机:2026-08')
  })

  it('keeps only 反馈原因 in 客户反馈 when there is no 7分以下分布', () => {
    expect(
      buildQuestionnaireFollowupFeedback({
        feedbackReasonSummary: '功能有缺失（1）',
      }),
    ).toBe('反馈原因：功能有缺失（1）')
  })

  it('joins callback non-ten fields into 客户反馈', () => {
    const item = {
      importMonth: '2026-06',
      customerName: '客户A',
      customerCode: 'C1',
      productName: '弹性公网IP',
      originalTicketId: 'T-001',
      score: 8,
      dissatisfactionReason: '处理周期长',
      customerRequest: '无法绑定弹性公网IP',
      problemCause: '配置入口缺失',
    }
    expect(buildCallbackNonTenFollowupFeedback(item)).toBe(
      '原工单编号：T-001；投诉整体服务评价：8；不满原因：处理周期长；客户请求内容：无法绑定弹性公网IP；问题原因：配置入口缺失',
    )
    expect(toCallbackNonTenFollowupRow(item).itemKey).toBe('c:T-001')
  })

  it('collects checked rows for 待省代表回访 / 待内部提单 and strips item keys on export', () => {
    const questionnaire = [
      {
        itemKey: 'q:C1:弹性公网IP:2026-06',
        importMonths: ['2026-06'],
        customerName: '中国铁塔',
        customerCode: 'C1',
        productName: '弹性公网IP',
        scoreBreakdown: '旧问卷*6分*1次',
        feedbackReasonSummary: '功能有缺失（1）',
      },
    ]
    const callback = [
      {
        itemKey: 'c:T-001',
        importMonth: '2026-06',
        customerName: '客户A',
        customerCode: 'C1',
        productName: '弹性公网IP',
        originalTicketId: 'T-001',
        score: 8,
        dissatisfactionReason: '处理周期长',
      },
    ]
    const decisions = new Map([
      ['q:C1:弹性公网IP:2026-06', { needCustomerVisit: true, needInternalTrace: true }],
      ['c:T-001', { needCustomerVisit: true, needInternalTrace: false }],
    ])

    const visitRows = collectFollowupExportRows(questionnaire, callback, decisions, 'needCustomerVisit')
    const traceRows = collectFollowupExportRows(questionnaire, callback, decisions, 'needInternalTrace')
    expect(visitRows).toHaveLength(2)
    expect(traceRows).toHaveLength(1)
    expect(traceRows[0].itemKey).toBe('q:C1:弹性公网IP:2026-06')
    expect(buildFollowupTableExportRows(visitRows)[0]).toEqual({
      数据月份: '2026-06',
      客户名称: '中国铁塔',
      客户编码: 'C1',
      登录账号名称: '',
      产品名称: '弹性公网IP',
      相应投诉工单: '',
      客户反馈: '7分以下分布：旧问卷*6分*1次；反馈原因：功能有缺失（1）',
    })
    expect(toJiraArchivePayload(traceRows[0])).toMatchObject({
      itemKey: 'q:C1:弹性公网IP:2026-06',
      sourceType: 'questionnaire',
      customerName: '中国铁塔',
      productName: '弹性公网IP',
    })
  })

  // 2026-12-18 设计 D9：存档溯源补存来源原始记录 id（取清单条目的入选记录 id）
  it('D9 存档 payload 带 sourceRecordIds：官网条目取入选记录 id，投诉回访条目取自身记录 id', () => {
    const questionnaire = {
      itemKey: 'q:C1:弹性公网IP:2026-06',
      importMonths: ['2026-06'],
      customerName: '中国铁塔',
      customerCode: 'C1',
      productName: '弹性公网IP',
      evidenceRecordIds: ['r-1', 'r-2', 'r-1', ''],
    }
    const payload = toJiraArchivePayload(toQuestionnaireFollowupRow(questionnaire))
    expect(payload.sourceRecordIds).toEqual(['r-1', 'r-2'])

    // 投诉回访条目没有 evidenceRecordIds（buildPostUseCallbackNonTenRecords 不产出），来源 = 它自己的回访工单记录 id
    const callback = {
      itemKey: 'c:T-009',
      importMonth: '2026-06',
      customerName: '客户A',
      customerCode: 'C1',
      productName: '弹性公网IP',
      originalTicketId: 'T-009',
      id: 'r-cb-T009',
    }
    expect(toJiraArchivePayload(toCallbackNonTenFollowupRow(callback)).sourceRecordIds).toEqual(['r-cb-T009'])

    // 合并行（官网 ∪ 短信）：sourceRecordIds 取并集，随存档 payload 一起带出
    const merged = mergeFollowupEntries([
      { ...questionnaire, channel: 'console', evidenceRecordIds: ['r-1'] },
      { ...questionnaire, itemKey: 's:C1:弹性公网IP:2026-06', channel: 'sms', evidenceRecordIds: ['r-9'] },
    ])
    expect(toJiraArchivePayload(merged[0]).sourceRecordIds).toEqual(['r-1', 'r-9'])
  })

  // 12-19 设计 D3：【原话】段逐条过滤占位词；过滤后为空则整段不输出
  it('原话为占位词（无/不涉及）时文本不含「【原话】」', () => {
    expect(
      buildQuestionnaireFollowupFeedback({
        scoreBreakdown: '旧问卷*6分*1次',
        feedbackReasonSummary: '功能有缺失（1）',
        quoteSummary: '无/不涉及（2）',
      }),
    ).toBe('7分以下分布：旧问卷*6分*1次；反馈原因：功能有缺失（1）')
    // 多条原话时只剔除占位词条目，真实条目连同次数后缀保留
    expect(
      buildQuestionnaireFollowupFeedback({
        quoteSummary: '无/不涉及（2）；页面加载太慢（1）',
      }),
    ).toBe('【原话】页面加载太慢（1）')
  })

  it('原话为真实内容时照常输出', () => {
    expect(
      buildQuestionnaireFollowupFeedback({
        scoreBreakdown: '旧问卷*6分*1次',
        feedbackReasonSummary: '功能有缺失（1）',
        quoteSummary: '远程登录的时候，密码一直输入不了。（1）',
      }),
    ).toBe('7分以下分布：旧问卷*6分*1次；反馈原因：功能有缺失（1）；【原话】远程登录的时候，密码一直输入不了。（1）')
  })

  // 12-19 批次 A3：外层【原话】前缀不再拼进客户反馈文本（两个列表列 + 导出列）
  it('客户反馈列不再带外层【原话】前缀（源码断言）', () => {
    const read = (url) => fs.readFileSync(url, 'utf8')
    for (const url of [
      new URL('./callbackFollowupTables.js', import.meta.url),
      new URL('../../pages/PostUseJiraTab.jsx', import.meta.url),
      new URL('../../pages/Feedbacks.jsx', import.meta.url),
    ]) {
      expect(read(url)).not.toContain('【原话】{value}')
    }
    // :127 行的旧断言形态（整段前缀）不再回潮
    expect(read(new URL('./callbackFollowupTables.js', import.meta.url))).not.toContain(
      '`【原话】${item.quoteSummary}`',
    )
  })

  // 12-20 设计 D7 / D16 / D17：发送/存档时把勾选的官网行与短信行按「客户 × 产品 × 月份」合并成一条
  describe('mergeFollowupEntries（发送/存档合并，12-20 修订）', () => {
    const consoleEntry = {
      itemKey: 'q:C2:弹性公网IP:2026-06',
      channel: 'console',
      customerName: '普通客户',
      customerCode: 'C2',
      productName: '弹性公网IP',
      importMonths: ['2026-06'],
      scoreBreakdown: '未填写问卷名*5分*1次',
      feedbackReasonSummary: '满意原因C（1）',
      quoteSummary: '官网原话（1）',
      recommendedReason: '官网建议文案',
      evidenceRecordIds: ['r3', 'r4'],
    }
    const smsEntry = {
      itemKey: 's:C2:弹性公网IP:2026-06',
      channel: 'sms',
      customerName: '普通客户',
      customerCode: 'C2',
      productName: '弹性公网IP',
      importMonths: ['2026-06'],
      scoreBreakdown: '短信·移动云产品使用场景*4分*1次',
      feedbackReasonSummary: '短信客户回复原话（1）',
      quoteSummary: '短信原话（1）',
      recommendedReason: '短信建议文案',
      evidenceRecordIds: ['r5'],
    }

    it('勾选官网行 + 短信行 → 合并为一条，身份用 q: 键，反馈含带「短信渠道」标识的短信段落', () => {
      const rows = mergeFollowupEntries([consoleEntry, smsEntry])
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        itemKey: 'q:C2:弹性公网IP:2026-06',
        sourceType: 'questionnaire',
        数据月份: '2026-06',
        客户名称: '普通客户',
        产品名称: '弹性公网IP',
        recommendedReason: '官网建议文案',
      })
      expect(rows[0].客户反馈).toBe(
        '7分以下分布：未填写问卷名*5分*1次；反馈原因：满意原因C（1）；【原话】官网原话（1）；【短信渠道】7分以下分布：短信·移动云产品使用场景*4分*1次；反馈原因：短信客户回复原话（1）；【原话】短信原话（1）',
      )
      // sourceRecordIds = 官网 ∪ 短信，官网在前
      expect(rows[0].sourceRecordIds).toEqual(['r3', 'r4', 'r5'])
    })

    it('只勾短信行 → 也产生一条，身份仍是 q: 键（s: 换 q:），建议文案取短信的', () => {
      const rows = mergeFollowupEntries([smsEntry])
      expect(rows).toHaveLength(1)
      expect(rows[0].itemKey).toBe('q:C2:弹性公网IP:2026-06')
      expect(rows[0].recommendedReason).toBe('短信建议文案')
      expect(rows[0].sourceRecordIds).toEqual(['r5'])
      expect(rows[0].客户反馈).toContain('【短信渠道】')
    })

    it('只勾官网行 → 一条，内容与未合并时完全一致（只多 sourceRecordIds）', () => {
      const [merged] = mergeFollowupEntries([consoleEntry])
      const plain = toQuestionnaireFollowupRow(consoleEntry)
      expect(merged).toMatchObject({ ...plain, sourceRecordIds: ['r3', 'r4'] })
    })

    it('不同客户或不同月份的行不合并', () => {
      const otherMonthSms = { ...smsEntry, itemKey: 's:C2:弹性公网IP:2026-07', importMonths: ['2026-07'], evidenceRecordIds: ['r9'] }
      const otherCustomerConsole = { ...consoleEntry, itemKey: 'q:C9:弹性公网IP:2026-06', customerName: '别的客户', customerCode: 'C9', evidenceRecordIds: ['r8'] }
      const rows = mergeFollowupEntries([consoleEntry, otherMonthSms, otherCustomerConsole])
      expect(rows.map((row) => row.itemKey)).toEqual([
        'q:C2:弹性公网IP:2026-06',
        'q:C2:弹性公网IP:2026-07',
        'q:C9:弹性公网IP:2026-06',
      ])
    })

    it('collectFollowupExportRows 传入 smsItems 后，勾选的短信行与同组官网行合并；不传时行为不变', () => {
      const decisions = new Map([
        [consoleEntry.itemKey, { needCustomerVisit: true }],
        [smsEntry.itemKey, { needCustomerVisit: true }],
      ])
      // 不传 smsItems：只有官网行（旧行为）
      expect(collectFollowupExportRows([consoleEntry], [], decisions, 'needCustomerVisit')).toHaveLength(1)
      // 传入 smsItems：两行都勾选，合并为一条
      const merged = collectFollowupExportRows([consoleEntry], [], decisions, 'needCustomerVisit', [smsEntry])
      expect(merged).toHaveLength(1)
      expect(merged[0].itemKey).toBe('q:C2:弹性公网IP:2026-06')
      expect(merged[0].sourceRecordIds).toEqual(['r3', 'r4', 'r5'])
      // 只勾短信行（官网行未勾选）：仍产生一条 q: 键记录
      const onlySms = new Map([[smsEntry.itemKey, { needCustomerVisit: true }]])
      const rows = collectFollowupExportRows([consoleEntry], [], onlySms, 'needCustomerVisit', [smsEntry])
      expect(rows).toHaveLength(1)
      expect(rows[0].itemKey).toBe('q:C2:弹性公网IP:2026-06')
      expect(rows[0].sourceRecordIds).toEqual(['r5'])
    })
  })

  describe('E5 回访邮件附件按来源分表（设计 §3.3）', () => {
    const owner = { customerName: '客户甲', productName: '弹性公网IP', importMonth: '2026-10' }
    /** @param {Record<string, any>} [overrides] */
    const detail = (overrides) => /** @type {any} */ ({
      id: 'x', sourceRecordIds: ['x'], channel: 'console', surveyName: '', createdAt: '', feedbackReasons: [],
      scene: '', sourceProductName: '', followUpTicketId: '', originalTicketId: '', lowScoreReason: '', ...overrides,
    })

    it('④ 附件按来源分表；无记录的来源不出表；主表仍在第一张', () => {
      const entries = /** @type {any} */ ([{
        owner,
        groups: [
          { sourceType: 'questionnaire', records: [detail({ id: 'w1', surveyName: '控制台评分', createdAt: '2026-10-01 09:00:00', feedbackReasons: ['卡顿'] })] },
          { sourceType: 'sms', records: [detail({ id: 's1', channel: 'sms', scene: '使用', createdAt: '2026-10-02 08:00:00', feedbackReasons: ['太贵'] })] },
        ],
      }])
      const sheets = buildSourceDetailSheets(entries)
      // 没有投诉回访记录 → 不出「投诉处理-电话回访」表
      expect(sheets.map((s) => s.sheetName)).toEqual(['官网问卷类', '短信渠道'])
      expect(sheets[0].rows).toEqual([{
        问卷名: '控制台评分', 填答时间: '2026-10-01 09:00:00', 反馈原因: '卡顿', 产品规格: '', 所属条目: '客户甲 / 弹性公网IP / 2026-10',
      }])
      expect(sheets[1].rows[0]).toMatchObject({ 问卷场景: '使用', 客户回复时间: '2026-10-02 08:00:00', 反馈原因: '太贵', 所属条目: '客户甲 / 弹性公网IP / 2026-10' })

      const wb = buildFollowupTableWorkbook([], '待省代表回访表', sheets)
      expect(wb.SheetNames).toEqual(['待省代表回访表', '官网问卷类', '短信渠道'])
      expect(XLSX.utils.sheet_to_json(wb.Sheets['官网问卷类'])).toEqual(sheets[0].rows)
    })

    it('不传明细表时与原来完全一致（只有主表）', () => {
      const wb = buildFollowupTableWorkbook([], '待省代表回访表')
      expect(wb.SheetNames).toEqual(['待省代表回访表'])
      const wbEmpty = buildFollowupTableWorkbook([], '待省代表回访表', buildSourceDetailSheets([]))
      expect(wbEmpty.SheetNames).toEqual(['待省代表回访表'])
    })

    it('⑤ 明细表含「产品规格」列，弹性公网IP 条目下的共享带宽记录该列为「共享带宽」；为空时取产品名称', () => {
      const sheets = buildSourceDetailSheets([{
        owner,
        groups: [{ sourceType: 'questionnaire', records: [
          detail({ id: 'a', sourceProductName: '共享带宽', createdAt: '2026-10-01 09:00:00' }),
          detail({ id: 'b', sourceProductName: '弹性公网IP', createdAt: '2026-10-03 09:00:00' }),
        ] }],
      }])
      expect(sheets[0].rows.map((r) => r['产品规格'])).toEqual(['共享带宽', '弹性公网IP'])
    })

    it('成对反馈（官网行 + 选项行）合并后只占一行（D32）；投诉回访表列正确', () => {
      const sheets = buildSourceDetailSheets([{
        owner,
        groups: [
          { sourceType: 'questionnaire', records: [detail({ id: 'w1', sourceRecordIds: ['w1', 'o1'], surveyName: '控制台体验问卷', feedbackReasons: ['页面卡顿'] })] },
          { sourceType: 'callback', records: [detail({ id: 'c1', channel: 'callback', followUpTicketId: 'FH-1', originalTicketId: 'GD-1', lowScoreReason: '处理慢', sourceProductName: '弹性公网IP' })] },
        ],
      }])
      expect(sheets.map((s) => s.sheetName)).toEqual(['官网问卷类', '投诉处理-电话回访'])
      expect(sheets[0].rows).toHaveLength(1)
      expect(sheets[1].rows[0]).toEqual({
        回访工单编号: 'FH-1', 原工单编号: 'GD-1', 不满原因: '处理慢', 产品规格: '弹性公网IP', 所属条目: '客户甲 / 弹性公网IP / 2026-10',
      })
    })

    it('buildSourceDetailSheetsForRows：一次请求取并集，按 id 归属到各自的主表行（同客户同产品不同月份分开）', async () => {
      const calls = []
      /** @param {string[]} ids */
      const fetchGroups = async (ids) => {
        calls.push(ids)
        return /** @type {any} */ ({ groups: [
          { sourceType: 'questionnaire', records: [
            detail({ id: 'm10-a', sourceRecordIds: ['m10-a'], surveyName: '十月问卷', createdAt: '2026-10-01 09:00:00' }),
            detail({ id: 'm09-a', sourceRecordIds: ['m09-a'], surveyName: '九月问卷', createdAt: '2026-09-01 09:00:00' }),
          ] },
        ] })
      }
      const rows = [
        { itemKey: 'q:C1:弹性公网IP:2026-10', 客户名称: '客户甲', 产品名称: '弹性公网IP', 数据月份: '2026-10', sourceRecordIds: ['m10-a'] },
        { itemKey: 'q:C1:弹性公网IP:2026-09', 客户名称: '客户甲', 产品名称: '弹性公网IP', 数据月份: '2026-09', sourceRecordIds: ['m09-a', 'm10-a'] },
        { itemKey: 'c:legacy', 客户名称: '存量客户', 产品名称: '云监控', 数据月份: '2026-10' },
      ]
      const sheets = await buildSourceDetailSheetsForRows(rows, fetchGroups)
      // 一次请求、id 并集去重；存量行没有 id 不参与
      expect(calls).toEqual([['m10-a', 'm09-a']])
      expect(sheets).toHaveLength(1)
      expect(sheets[0].sheetName).toBe('官网问卷类')
      // m10-a 首次归属到 10 月行（先出现的行），m09-a 归属 9 月行
      expect(sheets[0].rows.map((r) => [r['问卷名'], r['所属条目']])).toEqual([
        ['十月问卷', '客户甲 / 弹性公网IP / 2026-10'],
        ['九月问卷', '客户甲 / 弹性公网IP / 2026-09'],
      ])
      // 全部行都没有 id → 不请求
      const none = await buildSourceDetailSheetsForRows([{ 客户名称: 'x' }], fetchGroups)
      expect(none).toEqual([])
      expect(calls).toHaveLength(1)
    })
  })
})
