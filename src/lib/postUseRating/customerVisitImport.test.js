import { describe, expect, it } from 'vitest'
import {
  buildQuestionnaireSourceItemKey,
  executeCustomerVisitImport,
  findExistingVisitRecord,
  parseRatingScoreFromText,
  normalizeCustomerVisitRow,
  runCustomerVisitImportDryRun,
  stableVisitRecordId,
} from './customerVisitImport.js'
import { questionnaireCallbackItemKey } from './callbackRecommendations.js'
import { loadVisitRecords, META_KEY_POST_USE_VISITS } from './visitRecords.js'

describe('customerVisitImport', () => {
  it('parseRatingScoreFromText extracts leading score', () => {
    expect(parseRatingScoreFromText('1分*1')).toBe(1)
    expect(parseRatingScoreFromText('10分')).toBe(10)
    expect(parseRatingScoreFromText('8.5分（备注）')).toBe(8.5)
    expect(parseRatingScoreFromText('')).toBeNaN()
  })

  // 2026-12-19 设计 §3.8：导入查找第 1 步拼的 q: 键必须与清单条目键同构，否则永远查不到
  it('buildQuestionnaireSourceItemKey 与 questionnaireCallbackItemKey 同构', () => {
    const withCode = { customerCode: 'C001', customerName: '客户A', productName: '弹性公网IP', importMonths: ['2026-07'] }
    expect(buildQuestionnaireSourceItemKey(normalizeCustomerVisitRow({
      数据月份: '2026-07', 产品名称: '弹性公网IP', 客户名称: '客户A', 客户编码: 'C001',
    }))).toBe(questionnaireCallbackItemKey(withCode))

    const nameOnly = { customerCode: '', customerName: '客户B', productName: '云专线', importMonths: ['2026-08'] }
    expect(buildQuestionnaireSourceItemKey(normalizeCustomerVisitRow({
      数据月份: '2026-08', 产品名称: '云专线', 客户名称: '客户B', 客户编码: '',
    }))).toBe(questionnaireCallbackItemKey(nameOnly))

    // 两端空白：清单键经 normalizeText 去空白，导入键同样
    expect(buildQuestionnaireSourceItemKey(normalizeCustomerVisitRow({
      数据月份: ' 2026-07 ', 产品名称: ' 弹性公网IP ', 客户名称: '客户A', 客户编码: ' C001 ',
    }))).toBe(questionnaireCallbackItemKey({ ...withCode, importMonths: ['2026-07'] }))
  })

  /**
   * 构造一条回访记录（与预导入接口写入的形态一致）
   * @param {Partial<import('./visitRecords.js').PostUseVisitRecord>} [overrides]
   * @returns {import('./visitRecords.js').PostUseVisitRecord}
   */
  const makeVisit = (overrides = {}) => ({
    id: 'visit-x',
    visitMonth: '2026-07',
    importMonth: '2026-07',
    productName: '弹性公网IP',
    customerName: '客户A',
    customerCode: 'C001',
    feedbackSummary: '',
    ratingText: '',
    userInfo: '客户A / C001',
    internalConclusion: '',
    updatedAt: '2026-07-01T00:00:00.000Z',
    originalTicketId: '',
    sourceItemKey: '',
    sourceRecordIds: [],
    userFeedbackText: '',
    scoreSource: '',
    visitResult: '',
    ...overrides,
  })

  /** @param {Record<string, unknown>} [extra] */
  const rowOf = (extra = {}) => normalizeCustomerVisitRow({
    数据月份: '2026-07', 产品名称: '弹性公网IP', 客户名称: '客户A', 客户编码: 'C001', 回访结果: '已回访',
    ...extra,
  })

  // 2026-12-19 设计 §3.8 四步查找：每一步各命中一次；四步都不中返回 null（由 execute 新增）
  it('findExistingVisitRecord 四步查找：每步各命中一次，都不中返回 null', () => {
    const legacyByTicket = makeVisit({ id: 'legacy-ticket', originalTicketId: 'T-001' })
    const legacyByKey = makeVisit({ id: 'legacy-key' })
    const freshByKey = makeVisit({ id: 'fresh-key', sourceItemKey: 'q:C001:弹性公网IP:2026-07' })
    const freshByTicket = makeVisit({
      id: 'fresh-ticket', originalTicketId: 'T-001', sourceItemKey: 'c:T-001',
    })
    const otherMonth = makeVisit({ id: 'other-month', visitMonth: '2026-06', importMonth: '2026-06', sourceItemKey: 'q:C001:弹性公网IP:2026-06' })
    const all = [legacyByTicket, legacyByKey, freshByKey, freshByTicket, otherMonth]

    // 第 1 步 a：行带工单号 → c: 键
    expect(findExistingVisitRecord(all, rowOf({ 相应投诉工单: 'T-001' }), '2026-07')?.id).toBe('fresh-ticket')
    // 第 1 步 b：行不带工单号 → q: 键
    expect(findExistingVisitRecord(all, rowOf(), '2026-07')?.id).toBe('fresh-key')
    // 第 2 步：行带工单号、c: 键没找到 → 按 originalTicketId 找旧记录
    expect(findExistingVisitRecord(
      [legacyByTicket, legacyByKey, freshByKey],
      rowOf({ 相应投诉工单: 'T-001' }),
      '2026-07',
    )?.id).toBe('legacy-ticket')
    // 第 3 步：行不带工单号、q: 键没找到 → 同身份里 sourceItemKey 为空的旧记录
    expect(findExistingVisitRecord(
      [legacyByTicket, legacyByKey],
      rowOf(),
      '2026-07',
    )?.id).toBe('legacy-key')
    // 第 4 步：四步都不中 → null（身份不同/月份不同都不算命中）
    expect(findExistingVisitRecord([], rowOf(), '2026-07')).toBeNull()
    expect(findExistingVisitRecord([otherMonth], rowOf(), '2026-07')).toBeNull()
    expect(findExistingVisitRecord([freshByKey], rowOf(), '2026-06')).toBeNull()
  })

  it('stableVisitRecordId is deterministic for same keys', () => {
    expect(stableVisitRecordId('2026-05', '云专线', '客户A/C001')).toBe(
      stableVisitRecordId('2026-05', '云专线', '客户A/C001'),
    )
    expect(stableVisitRecordId('2026-05', '云专线', '客户A/C001')).not.toBe(
      stableVisitRecordId('2026-05', '云专线', '客户B/C002'),
    )
  })

  // 2026-12-19 设计 D21：新记录 id 加入 sourceItemKey；不传时与旧算法（三项）一致
  it('D21 stableVisitRecordId：sourceItemKey 不同则 id 不同；不传 sourceItemKey 与旧算法一致', () => {
    const legacy = stableVisitRecordId('2026-07', '弹性公网IP', '客户A/C001')
    // 旧算法基线：FNV-1a(m\0p\0c)，三项——不传 / 传空串 / 传空白都必须等于它
    expect(stableVisitRecordId('2026-07', '弹性公网IP', '客户A/C001', undefined)).toBe(legacy)
    expect(stableVisitRecordId('2026-07', '弹性公网IP', '客户A/C001', '')).toBe(legacy)
    expect(stableVisitRecordId('2026-07', '弹性公网IP', '客户A/C001', '   ')).toBe(legacy)

    const consoleId = stableVisitRecordId('2026-07', '弹性公网IP', '客户A/C001', 'q:C001:弹性公网IP:2026-07')
    const callbackId = stableVisitRecordId('2026-07', '弹性公网IP', '客户A/C001', 'c:T-001')
    // 同客户同产品同月：官网条目与投诉回访条目是两条记录，id 必须不同
    expect(consoleId).not.toBe(callbackId)
    // 新算法与旧算法不同：旧记录删除后重新发送产生的是另一条记录（设计 §3.6 预期行为）
    expect(consoleId).not.toBe(legacy)
    // 确定性 + sourceItemKey 两端空白不参与（与 hashVisitKey 的 trim 一致）
    expect(stableVisitRecordId('2026-07', '弹性公网IP', '客户A/C001', ' c:T-001 ')).toBe(callbackId)
  })

  it('normalizes customer visit fields from the new template', () => {
    const row = normalizeCustomerVisitRow({
      数据月份: '2026-06',
      产品名称: '云专线',
      客户名称: '客户A',
      客户编码: 'C001',
      回访结果: '电话已回访',
      内部评估: '待跟进',
      备注: '补充说明',
    })

    expect(row.customerName).toBe('客户A')
    expect(row.customerCode).toBe('C001')
    expect(row.userInfoDetail).toBe('客户A / C001')
    expect(row.feedbackSummary).toBe('电话已回访')
    expect(row.visitFeedbackDetail).toBe('电话已回访')
    expect(row.internalEvaluationDetail).toBe('待跟进')
    expect(row.remark).toBe('补充说明')
  })

  it('2026-11-09 模板对齐：相应投诉工单/经办人/客户反馈 直传列名兜底 + 可选列允许为空', () => {
    const row = normalizeCustomerVisitRow({
      数据月份: '2026-10',
      产品名称: '云监控',
      客户名称: '客户B',
      客户编码: '',      // 允许为空
      回访结果: '这里是回访结果',
      相应投诉工单: 'TS2026100100001',
      经办人: '示例',
      客户反馈: '7分以下分布：控制台*1分*1次',
      内部评估: '',      // 允许为空
    })
    expect(row.originalTicketId).toBe('TS2026100100001')
    expect(row.assigneeName).toBe('示例')
    expect(row.userFeedbackText).toBe('7分以下分布：控制台*1分*1次')
    expect(row.internalEvaluationDetail).toBe('')
    expect(row.customerCode).toBe('')
  })

  it('2026-11-09 回访结果必填：缺回访结果的行进 unmatched，不再入库', async () => {
    const storedMeta = new Map()
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    const result = await executeCustomerVisitImport({
      adapter,
      rows: [
        {
          数据月份: '2026-10',
          产品名称: '云监控',
          客户名称: '客户B',
          // 回访结果缺失 → 应被拒
          客户编码: 'E001',
        },
        {
          数据月份: '2026-10',
          产品名称: '云监控',
          客户名称: '客户C',
          客户编码: 'E002',
          回访结果: '正常回访',
        },
      ],
      importMonth: '2026-10',
    })
    expect(result.visitRecords).toHaveLength(1)
    // 2026-12-19 设计 §3.8：unmatched 只剩「必填缺失」一种原因——第 2 行不再因匹配不到明细被拒
    expect(result.unmatched).toHaveLength(1)
    expect(result.unmatched[0].rowIndex).toBe(1)
    expect(result.unmatched[0].reason).toContain('回访结果')
  })

  // 2026-12-19 设计 §3.8 F4：导入不再挂接用后即评明细——原挂接断言删除，回访记录本身的断言保留。
  // adapter.putRecords 是旧实现写 records 表的兜底出口，用 spy 锁定它不再被调用（挂接回潮即红）
  it('imports the customer visit record without attaching it to a rating record', async () => {
    const storedMeta = new Map()
    let putRecordsCalls = 0
    // putRecords 是旧实现写 records 表的兜底出口：当前 adapter 契约里没有它，这里故意挂上以锁定它不再被调用
    const adapter = /** @type {any} */ ({
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
      putRecords: async () => { putRecordsCalls += 1 },
    })
    const result = await executeCustomerVisitImport({
      adapter,
      rows: [
        {
          数据月份: '2026-06',
          产品名称: '云专线',
          客户名称: '客户A',
          客户编码: 'C001',
          回访结果: '客户确认当前方案无法满足',
          内部评估: '建议进入需求池',
          备注: '下月再联系',
        },
      ],
      importMonth: '2026-06',
    })

    expect(putRecordsCalls).toBe(0)
    expect(result.visitRecords[0].importMonth).toBe('2026-06')
    expect(result.detailedFieldMissingCount).toBe(0)
    expect(result.unmatched).toHaveLength(0)
    const saved = await loadVisitRecords({ getMeta: async (key) => storedMeta.get(key), putMeta: async () => {} })
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({
      visitResult: '客户确认当前方案无法满足',
      internalEvaluationDetail: '建议进入需求池',
      remark: '下月再联系',
      evaluationSubmitted: true,
    })
  })

  it('marks evaluationSubmitted=false when 内部评估 column is empty on import', () => {
    const dry = runCustomerVisitImportDryRun({
      rows: [
        {
          数据月份: '2026-10',
          产品名称: '云专线',
          客户名称: '客户B',
          客户编码: 'C002',
          回访结果: '电话已回访',
          内部评估: '',
        },
      ],
      importMonth: '2026-10',
    })
    expect(dry.visitRecords[0].evaluationSubmitted).toBe(false)
    expect(dry.visitRecords[0].internalEvaluationDetail).toBe('')
  })

  // 2026-12-19 设计 §3.8 改写：三行都不带「相应投诉工单」，全部走第 3 步查找。
  // 首次导入：三行各自新增（同一次导入内的行互相看不见），来源信息都为空。
  // 重导：三行都查到同一条，后一行覆盖前一行——用例只验证「重导不新增记录」。
  // 这种数据只用于验证查找规则本身，实际导入中不会出现（D33：一行对应一条回访记录）。
  it('keeps every row for the same customer, product, and month on first import, and reimport does not duplicate them', async () => {
    const storedMeta = new Map()
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    const rows = [
      {
        数据月份: '2026-06',
        产品名称: '云专线',
        客户名称: '客户A',
        客户编码: 'C001',
        回访结果: '第一次回访',
        内部评估: '需求接纳',
        备注: '甲',
      },
      {
        数据月份: '2026-06',
        产品名称: '云专线',
        客户名称: '客户A',
        客户编码: 'C001',
        回访结果: '第一次回访',
        内部评估: '需求接纳',
        备注: '甲',
      },
      {
        数据月份: '2026-06',
        产品名称: '云专线',
        客户名称: '客户A',
        客户编码: 'C001',
        回访结果: '第二次回访',
        内部评估: '待客户反馈',
        备注: '乙',
      },
    ]
    const first = await executeCustomerVisitImport({
      adapter,
      rows,
      importMonth: '2026-06',
    })

    expect(first.visitRecords).toHaveLength(3)
    const savedFirst = await loadVisitRecords(adapter)
    expect(savedFirst).toHaveLength(3)
    expect(new Set(savedFirst.map((item) => item.id)).size).toBe(3)
    // 新增记录的来源信息为空（D19.5）
    for (const record of savedFirst) {
      expect(record.sourceItemKey || '').toBe('')
      expect(record.scoreSource || '').toBe('')
    }

    await executeCustomerVisitImport({
      adapter,
      rows,
      importMonth: '2026-06',
    })
    const saved = await loadVisitRecords(adapter)
    // 重导不新增记录
    expect(saved).toHaveLength(3)
  })

  // 2026-12-19 设计 §3.8 改写：旧的一条 + 新增两行。两行都不带工单号，都走第 3 步查到同一条旧记录，
  // 后一行覆盖前一行——结果仍为 1 条。这种数据只用于验证查找规则，实际导入中不会出现（D33）。
  it('updates a previously stored single visit; rows without a ticket all resolve to it', async () => {
    const legacyId = stableVisitRecordId('2026-06', '云专线', 'C001')
    const storedMeta = new Map([
      [META_KEY_POST_USE_VISITS, {
        records: [{
          id: legacyId,
          importMonth: '2026-06',
          visitMonth: '2026-06',
          productName: '云专线',
          customerName: '客户A',
          customerCode: 'C001',
          visitResult: '旧回访',
          internalConclusion: '待客户反馈',
        }],
      }],
    ])
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    await executeCustomerVisitImport({
      adapter,
      rows: [
        {
          数据月份: '2026-06',
          产品名称: '云专线',
          客户名称: '客户A',
          客户编码: 'C001',
          回访结果: '更正后的回访',
          内部评估: '需求接纳',
          备注: '甲',
        },
        {
          数据月份: '2026-06',
          产品名称: '云专线',
          客户名称: '客户A',
          客户编码: 'C001',
          回访结果: '第二条回访',
          内部评估: '待客户反馈',
          备注: '乙',
        },
      ],
      importMonth: '2026-06',
    })

    const saved = await loadVisitRecords(adapter)
    expect(saved).toHaveLength(1)
    expect(saved[0].id).toBe(legacyId)
    expect(saved[0].visitResult).toBe('第二条回访')
  })

  // 2026-11-10 覆盖语义（用户拍板）：身份键 = 同月+同产品+同客户（不含内容/次序）；
  // 同键覆盖消除重复；人工编辑域（manualEditedFields）导入不冲掉。
  it('reimport keeps the visit id so linked attachments remain associated', async () => {
    const storedMeta = new Map()
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    await executeCustomerVisitImport({
      adapter,
      rows: [{ 数据月份: '2026-10', 产品名称: '云专线', 客户名称: '客户A', 客户编码: 'C1', 回访结果: '第一次回访' }],
      importMonth: '2026-10',
    })
    const originalId = (await loadVisitRecords(adapter))[0].id
    // 内容变化（旧 bug：id 含内容与次序 → 再导变第二条）
    await executeCustomerVisitImport({
      adapter,
      rows: [{ 数据月份: '2026-10', 产品名称: '云专线', 客户名称: '客户A', 客户编码: 'C1', 回访结果: '第一次回访（更新）' }],
      importMonth: '2026-10',
    })
    const saved = await loadVisitRecords(adapter)
    expect(saved).toHaveLength(1)
    expect(saved[0].id).toBe(originalId)
    expect(saved[0].visitResult).toBe('第一次回访（更新）')
  })

  it('manual-edited fields survive reimport; import-origin values get overwritten', async () => {
    const storedMeta = new Map([
      [META_KEY_POST_USE_VISITS, {
        version: 1,
        records: [{
          id: 'manual-id', visitMonth: '2026-10', importMonth: '2026-10', productName: '云专线',
          customerName: '客户A', customerCode: 'C1', visitResult: '旧回访',
          internalEvaluationDetail: '人工评估结论', internalConclusion: '人工评估结论',
          assigneeName: '张三', remark: '人工备注', actionId: 'act-1', actionIds: ['act-1', 'act-2'],
          evaluationSubmitted: true, manualEditedFields: ['internalEvaluation', 'assigneeName', 'remark', 'actionIds'],
          fieldEditMeta: {
            internalEvaluation: { userId: 'u1', username: 'editor1', editedAt: '2026-10-03T10:00:00.000Z' },
            assigneeName: { userId: 'u1', username: 'editor1', editedAt: '2026-10-03T11:00:00.000Z' },
            remark: { userId: 'u2', username: 'editor2', editedAt: '2026-10-03T12:00:00.000Z' },
            actionIds: { userId: 'u2', username: 'editor2', editedAt: '2026-10-03T13:00:00.000Z' },
          },
        }, {
          id: 'plain-id', visitMonth: '2026-10', importMonth: '2026-10', productName: '云专线',
          customerName: '客户B', customerCode: 'C2', visitResult: '旧回访B',
          internalEvaluationDetail: '导入来源的评估', assigneeName: '导入来源的经办人',
        }, {
          id: 'cleared-id', visitMonth: '2026-10', importMonth: '2026-10', productName: '云专线',
          customerName: '客户C', customerCode: 'C3', visitResult: '旧回访C',
          internalEvaluationDetail: '', internalConclusion: '', assigneeName: '', remark: '',
          actionId: 'stale-act', actionIds: [],
          evaluationSubmitted: false,
          manualEditedFields: ['internalEvaluation', 'assigneeName', 'remark', 'actionIds'],
          fieldEditMeta: {
            internalEvaluation: { userId: 'u3', username: 'editor3', editedAt: '2026-10-04T10:00:00.000Z' },
            assigneeName: { userId: 'u3', username: 'editor3', editedAt: '2026-10-04T10:00:00.000Z' },
            remark: { userId: 'u3', username: 'editor3', editedAt: '2026-10-04T10:00:00.000Z' },
            actionId: { userId: 'u3', username: 'editor3', editedAt: '2026-10-04T10:00:00.000Z' },
          },
        }],
      }],
    ])
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    await executeCustomerVisitImport({
      adapter,
      rows: [
        { 数据月份: '2026-10', 产品名称: '云专线', 客户名称: '客户A', 客户编码: 'C1', 回访结果: '新回访A', 内部评估: '导入的评估A', 经办人: '李四', 备注: '导入的备注A' },
        { 数据月份: '2026-10', 产品名称: '云专线', 客户名称: '客户B', 客户编码: 'C2', 回访结果: '新回访B' },
        { 数据月份: '2026-10', 产品名称: '云专线', 客户名称: '客户C', 客户编码: 'C3', 回访结果: '新回访C', 内部评估: '导入评估C', 经办人: '李四', 备注: '导入备注C' },
      ],
      importMonth: '2026-10',
    })
    const saved = await loadVisitRecords(adapter)
    const a = saved.find((item) => item.id === 'manual-id')
    // 人工域：库值保留
    expect(a).toMatchObject({
      visitResult: '新回访A',
      internalEvaluationDetail: '人工评估结论',
      assigneeName: '张三',
      remark: '人工备注',
      actionId: 'act-1',
      actionIds: ['act-1', 'act-2'],
      evaluationSubmitted: true,
    })
    expect(a.fieldEditMeta).toMatchObject({
      internalEvaluation: { username: 'editor1' },
      assigneeName: { username: 'editor1' },
      remark: { username: 'editor2' },
      actionIds: { username: 'editor2' },
    })
    // 导入来源域：导入值（空）覆盖清空
    const b = saved.find((item) => item.id === 'plain-id')
    expect(b).toMatchObject({
      visitResult: '新回访B',
      internalEvaluationDetail: '',
      assigneeName: '',
    })
    const c = saved.find((item) => item.id === 'cleared-id')
    expect(c).toMatchObject({
      visitResult: '新回访C',
      internalEvaluationDetail: '',
      internalConclusion: '',
      assigneeName: '',
      remark: '',
      actionId: '',
      actionIds: [],
      evaluationSubmitted: false,
    })
    expect(c.fieldEditMeta.internalEvaluation.username).toBe('editor3')
    expect(saved).toHaveLength(3)
  })

  it('2026-11-19 优化建议（自动生成）重导保留：已生成建议不被模板列重建清掉；导入表即使带建议列也不回写', async () => {
    /** @type {Map<string, unknown>} */
    const storedMeta = new Map([
      [META_KEY_POST_USE_VISITS, {
        version: 1,
        records: [{
          id: 'with-opt', visitMonth: '2026-10', importMonth: '2026-10', productName: '云专线',
          customerName: '客户A', customerCode: 'C1', visitResult: '旧回访',
          userFeedbackText: '客户反馈原文',
          optimizationProduct: '建议P1', optimizationService: '建议S1', optimizationSource: 'llm',
        }, {
          id: 'no-opt', visitMonth: '2026-10', importMonth: '2026-10', productName: '云专线',
          customerName: '客户B', customerCode: 'C2', visitResult: '旧回访B',
        }],
      }],
    ])
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    await executeCustomerVisitImport({
      adapter,
      rows: [
        // 行 A：模板列正常；即使导入表被塞了建议列（额外列），也不得回写库内建议
        {
          数据月份: '2026-10', 产品名称: '云专线', 客户名称: '客户A', 客户编码: 'C1',
          回访结果: '新回访A', 客户反馈: '新客户反馈',
          '产品/技术优化（自动）': '表里手改的建议', '服务/流程改进（自动）': '表里手改的服务建议',
        },
        // 行 B：无建议的记录重导后仍无建议
        { 数据月份: '2026-10', 产品名称: '云专线', 客户名称: '客户B', 客户编码: 'C2', 回访结果: '新回访B' },
      ],
      importMonth: '2026-10',
    })
    const saved = await loadVisitRecords(adapter)
    const a = saved.find((item) => item.id === 'with-opt')
    // 优化三字段保留（生成链路产物），导入表的建议列不回写（"导入不加"拍板）
    expect(a.optimizationProduct).toBe('建议P1')
    expect(a.optimizationService).toBe('建议S1')
    expect(a.optimizationSource).toBe('llm')
    // 模板列正常被导入值覆盖
    expect(a.visitResult).toBe('新回访A')
    // 2026-12-19 设计 §3.8 D19.2：客户反馈属于来源字段，更新时保留原值，不被 Excel 的「客户反馈」列覆盖
    expect(a.userFeedbackText).toBe('客户反馈原文')
    const b = saved.find((item) => item.id === 'no-opt')
    expect(b.optimizationProduct || '').toBe('')
  })

  // 2026-12-19 设计 §3.8：导入不挂接明细——原「挂接快照里保留人工评估」用例只保留回访记录部分的断言
  it('keeps manual evaluation and editor metadata on the visit record on reimport', async () => {
    /** @type {Map<string, unknown>} */
    const storedMeta = new Map([
      [META_KEY_POST_USE_VISITS, {
        version: 1,
        records: [{
          id: 'manual-snapshot-visit',
          visitMonth: '2026-07',
          importMonth: '2026-07',
          productName: '云专线',
          customerName: '快照客户',
          customerCode: 'SNAP-1',
          internalEvaluationDetail: '人工结论',
          internalConclusion: '人工结论',
          assigneeName: '人工经办人',
          evaluationSubmitted: true,
          manualEditedFields: ['internalEvaluation', 'assigneeName'],
          fieldEditMeta: {
            internalEvaluation: { userId: 'u1', username: 'reviewer', editedAt: '2026-07-08T10:00:00.000Z' },
            assigneeName: { userId: 'u1', username: 'reviewer', editedAt: '2026-07-08T10:00:00.000Z' },
          },
        }],
      }],
    ])
    await executeCustomerVisitImport({
      adapter: {
        getMeta: async (key) => storedMeta.get(key),
        putMeta: async (key, value) => { storedMeta.set(key, value) },
      },
      rows: [{
        数据月份: '2026-07',
        产品名称: '云专线',
        客户名称: '快照客户',
        客户编码: 'SNAP-1',
        回访结果: '新回访结果',
        内部评估: '导入评估',
        经办人: '导入经办人',
      }],
      importMonth: '2026-07',
    })
    const visits = await loadVisitRecords({
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async () => {},
    })
    expect(visits[0]).toMatchObject({
      id: 'manual-snapshot-visit',
      visitResult: '新回访结果',
      internalEvaluationDetail: '人工结论',
      assigneeName: '人工经办人',
    })
  })


  // 2026-12-19 设计 §3.8「需要新增的用例」① + ②
  it('导入不覆盖客户反馈，且忽略 Excel 的「评分来源」列', async () => {
    const storedMeta = new Map([
      [META_KEY_POST_USE_VISITS, {
        version: 1,
        records: [
          makeVisit({
            id: 'existing-q',
            sourceItemKey: 'q:C001:弹性公网IP:2026-07',
            sourceRecordIds: ['rec-1', 'rec-2'],
            userFeedbackText: '发送时写入的客户反馈',
            scoreSource: '',
          }),
        ],
      }],
    ])
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    await executeCustomerVisitImport({
      adapter,
      rows: [{
        数据月份: '2026-07', 产品名称: '弹性公网IP', 客户名称: '客户A', 客户编码: 'C001',
        回访结果: '已回访', 客户反馈: 'Excel 里手改的客户反馈', 评分来源: '投诉回访',
      }],
      importMonth: '2026-07',
    })
    const saved = await loadVisitRecords(adapter)
    expect(saved).toHaveLength(1)
    // 更新已有记录：四个来源字段全部保留原值
    expect(saved[0]).toMatchObject({
      id: 'existing-q',
      sourceItemKey: 'q:C001:弹性公网IP:2026-07',
      sourceRecordIds: ['rec-1', 'rec-2'],
      userFeedbackText: '发送时写入的客户反馈',
      scoreSource: '',
      visitResult: '已回访',
    })

    // 四步都不中 → 新增记录：来源信息为空，scoreSource 不取 Excel 的值
    await executeCustomerVisitImport({
      adapter,
      rows: [{
        数据月份: '2026-09', 产品名称: '弹性公网IP', 客户名称: '新客户', 客户编码: 'NEW-1',
        回访结果: '新记录', 评分来源: '投诉回访',
      }],
      importMonth: '2026-09',
    })
    const added = (await loadVisitRecords(adapter)).find((item) => item.customerCode === 'NEW-1')
    expect(added).toMatchObject({
      scoreSource: '',
      visitResult: '新记录',
    })
    // 来源信息为空：没有清单条目键、没有来源记录（用解析后的实际值断言，避免 toMatchObject 对 undefined 的宽松匹配）
    expect(added?.sourceItemKey || '').toBe('')
    expect(added?.sourceRecordIds || []).toHaveLength(0)
    // 新增记录的 id 按三项算法（与落地前的记录同一算法）
    expect(added?.id).toBe(stableVisitRecordId('2026-09', '弹性公网IP', 'NEW-1'))
  })

  // 2026-12-19 设计 §3.8「需要新增的用例」③
  // 官网行只能由第 1 步（q: 键）命中：同身份下没有第 3 步能兜底的记录（短信 s: 键、投诉回访带工单号
  // 都被排除），第 1 步失效时它会变成新增 → 记录数变 4，用例即红。
  it('同身份三条记录（官网 / 短信 / 投诉回访）：带键的行各自更新，不串', async () => {
    const consoleKey = 'q:C001:弹性公网IP:2026-07'
    const storedMeta = new Map([
      [META_KEY_POST_USE_VISITS, {
        version: 1,
        records: [
          makeVisit({ id: 'visit-q', sourceItemKey: consoleKey, userFeedbackText: '官网的客户反馈' }),
          makeVisit({ id: 'visit-s', sourceItemKey: 's:C001:弹性公网IP:2026-07', userFeedbackText: '短信的客户反馈' }),
          makeVisit({ id: 'visit-c', sourceItemKey: 'c:T-100', originalTicketId: 'T-100', userFeedbackText: '投诉回访的客户反馈' }),
        ],
      }],
    ])
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    await executeCustomerVisitImport({
      adapter,
      rows: [
        // 官网行：不带工单号 → 第 1 步 q: 键命中
        { 数据月份: '2026-07', 产品名称: '弹性公网IP', 客户名称: '客户A', 客户编码: 'C001', 回访结果: '官网行的回访结果' },
        // 投诉回访行：带工单号 → 第 1 步 c: 键命中
        { 数据月份: '2026-07', 产品名称: '弹性公网IP', 客户名称: '客户A', 客户编码: 'C001', 回访结果: '投诉回访行的回访结果', 相应投诉工单: 'T-100' },
      ],
      importMonth: '2026-07',
    })
    const saved = await loadVisitRecords(adapter)
    expect(saved).toHaveLength(3)
    expect(saved.find((item) => item.id === 'visit-q')).toMatchObject({
      visitResult: '官网行的回访结果',
      originalTicketId: '',
      userFeedbackText: '官网的客户反馈',
    })
    expect(saved.find((item) => item.id === 'visit-c')).toMatchObject({
      visitResult: '投诉回访行的回访结果',
      originalTicketId: 'T-100',
      userFeedbackText: '投诉回访的客户反馈',
    })
    // 已知限制（设计 §3.8 未覆盖 12-20 短信独立条目）：Excel 行没有能区分官网/短信的列，
    // 短信记录不会被任何行更新——这里锁定现状，口径变更时本断言需同步
    expect(saved.find((item) => item.id === 'visit-s')?.visitResult).toBe('')
  })

  // 2026-12-19 设计 §3.8「需要新增的用例」④
  it('第 3 步先新后旧：同身份下优先更新 q: 键的新记录；新记录删除后才更新旧记录', async () => {
    const storedMeta = new Map([
      [META_KEY_POST_USE_VISITS, {
        version: 1,
        records: [
          makeVisit({ id: 'legacy-blank', sourceItemKey: '', visitResult: '旧记录原值' }),
          makeVisit({ id: 'fresh-q', sourceItemKey: 'q:C001:弹性公网IP:2026-07', visitResult: '新记录原值' }),
        ],
      }],
    ])
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    const row = { 数据月份: '2026-07', 产品名称: '弹性公网IP', 客户名称: '客户A', 客户编码: 'C001', 回访结果: '导入的回访结果' }

    await executeCustomerVisitImport({ adapter, rows: [row], importMonth: '2026-07' })
    let saved = await loadVisitRecords(adapter)
    expect(saved.find((item) => item.id === 'fresh-q')?.visitResult).toBe('导入的回访结果')
    expect(saved.find((item) => item.id === 'legacy-blank')?.visitResult).toBe('旧记录原值')

    // 删掉新记录后再导入，才轮到旧记录
    storedMeta.set(META_KEY_POST_USE_VISITS, {
      version: 1,
      records: [makeVisit({ id: 'legacy-blank', sourceItemKey: '', visitResult: '旧记录原值' })],
    })
    await executeCustomerVisitImport({ adapter, rows: [row], importMonth: '2026-07' })
    saved = await loadVisitRecords(adapter)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ id: 'legacy-blank', visitResult: '导入的回访结果' })
  })

  // 2026-12-19 设计 §3.8 第 2 步：行带工单号但 c: 键没找到 → 按 originalTicketId 找到落地前预导入的旧记录
  it('行带工单号、无 sourceItemKey 的旧记录按 originalTicketId 更新', async () => {
    const legacyId = stableVisitRecordId('2026-07', '弹性公网IP', 'C001')
    const storedMeta = new Map([
      [META_KEY_POST_USE_VISITS, {
        version: 1,
        records: [makeVisit({ id: legacyId, originalTicketId: 'T-200', sourceItemKey: '', visitResult: '旧回访' })],
      }],
    ])
    const adapter = {
      getMeta: async (key) => storedMeta.get(key),
      putMeta: async (key, value) => { storedMeta.set(key, value) },
    }
    await executeCustomerVisitImport({
      adapter,
      rows: [{
        数据月份: '2026-07', 产品名称: '弹性公网IP', 客户名称: '客户A', 客户编码: 'C001',
        回访结果: '按工单号更新', 相应投诉工单: 'T-200',
      }],
      importMonth: '2026-07',
    })
    const saved = await loadVisitRecords(adapter)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ id: legacyId, visitResult: '按工单号更新' })
  })
})
