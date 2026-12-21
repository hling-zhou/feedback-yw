import { describe, expect, it } from 'vitest'
import { buildPostUseCallbackLists } from './callbackListModel.js'

/**
 * 反馈库 tab 数据链（buildPostUseCallbackLists 直调）的输出形态守卫（T7，2026-11-21 平铺需求）。
 * 历史：本文件原为「口径对拍守卫」——用 buildPostUseStoryModel 的 callbackRecommendations /
 * callbackNonTenRecords 做参照物对拍；C8 起故事模型不再输出这两个字段，故改为直接断言
 * 清单模型输出（键集 / 条目归属 / 工单关查表生效）。
 * 并存期纪律：两壳操作同一服务端真源，UI 侧清单口径由本测试锚定。
 */

/** storyModel.test.js「builds callback recommendations…」同款 fixture */
const consoleRecords = [
  {
    id: 'r1',
    dataSourceType: 'post_use_rating',
    productName: '弹性公网IP',
    ratingScore: 6,
    channel: 'console',
    importMonth: '2026-06',
    commentText: '控制台原话1',
    rawText: '控制台原话1',
    lowScoreReason: '功能有缺失',
    feedbackReasonTexts: ['满意原因A', '建议A'],
    customerName: '中国铁塔某省公司',
    customerCode: 'C1',
    createdAt: '2026-06-03T10:00:00.000Z',
    surveyName: '旧问卷',
    touchpointPageName: '旧页面',
  },
  {
    id: 'r2',
    dataSourceType: 'post_use_rating',
    productName: '弹性公网IP',
    ratingScore: 5,
    channel: 'console',
    importMonth: '2026-06',
    commentText: '控制台原话2',
    rawText: '控制台原话2',
    lowScoreReason: '功能有缺失',
    feedbackReasonTexts: ['满意原因B', '建议B'],
    customerName: '中国铁塔某省公司',
    customerCode: 'C1',
    createdAt: '2026-06-05T10:00:00.000Z',
    surveyName: '控制台用后即评',
    touchpointPageName: '弹性公网IP详情页',
  },
  {
    id: 'r3',
    dataSourceType: 'post_use_rating',
    productName: '弹性公网IP',
    ratingScore: 4,
    channel: 'console',
    importMonth: '2026-06',
    commentText: '普通客户原话1',
    rawText: '普通客户原话1',
    lowScoreReason: '流程复杂',
    feedbackReasonTexts: ['满意原因C'],
    customerName: '普通客户',
    customerCode: 'C2',
    createdAt: '2026-06-06T10:00:00.000Z',
  },
  {
    id: 'r4',
    dataSourceType: 'post_use_rating',
    productName: '弹性公网IP',
    ratingScore: 5,
    channel: 'console',
    importMonth: '2026-06',
    commentText: '普通客户原话2',
    rawText: '普通客户原话2',
    lowScoreReason: '流程复杂',
    feedbackReasonTexts: ['满意原因D', '建议D'],
    customerName: '普通客户',
    customerCode: 'C2',
    createdAt: '2026-06-07T10:00:00.000Z',
  },
  {
    id: 'r5',
    dataSourceType: 'post_use_rating',
    productName: '弹性公网IP',
    ratingScore: 4,
    channel: 'sms',
    importMonth: '2026-06',
    scene: '移动云产品使用场景',
    commentText: '短信原话并入同一条目',
    rawText: '短信原话并入同一条目',
    customerName: '普通客户',
    customerCode: 'C2',
    createdAt: '2026-06-08T10:00:00.000Z',
  },
  {
    id: 'r6',
    dataSourceType: 'post_use_rating',
    productName: '弹性公网IP',
    channel: 'option',
    importMonth: '2026-06',
    customerName: '中国铁塔某省公司',
    customerCode: 'C1',
    createdAt: '2026-06-09T10:00:00.000Z',
    surveyName: '选项类问卷',
    touchpointPageName: '选项类触点页',
  },
]

const keyCustomers = ['中国铁塔']
const productNames = ['弹性公网IP']

const ticketRecords = [
  {
    id: 't1',
    dataSourceType: 'complaint_ticket',
    ticketId: 'TS-1001',
    customerName: '中国铁塔某省公司',
    customerRequest: '请尽快修复弹性公网IP的问题',
    handlingText: '处理意见：已定位网络抖动根因并修复',
  },
]

const callbackRecords = [
  {
    id: 'cb1',
    dataSourceType: 'post_use_rating',
    channel: 'callback',
    importMonth: '2026-06',
    productName: '弹性公网IP',
    ratingScore: 8,
    originalTicketId: 'TS-1001',
    customerName: '中国铁塔某省公司',
    customerCode: 'C1',
    lowScoreReason: '处理太慢',
    createdAt: '2026-06-10T10:00:00.000Z',
  },
]

describe('buildPostUseCallbackLists 输出形态（tab 链直调）', () => {
  // fixture 为字面对象（测试与 storyModel.test.js 同形态）；FeedbackRecord 类型局部放宽
  const allRecords = /** @type {any} */ ([...consoleRecords, ...callbackRecords])

  const viaListModel = buildPostUseCallbackLists({
    records: allRecords,
    productNames,
    keyCustomers,
    ticketRecords: /** @type {any} */ (ticketRecords),
  })

  it('官网问卷类 + 短信渠道清单：直接断言条目键与形态（C7：故事模型不再输出清单，对拍参照物已删除）', () => {
    // 2026-12-20 设计 D7：官网条目（q:）与短信条目（s:）是两类独立条目；按月分行后键恒为单月形式
    expect(viaListModel.recommendations.map((r) => r.itemKey)).toEqual([
      'q:C1:弹性公网IP:2026-06',
      'q:C2:弹性公网IP:2026-06',
    ])
    expect(viaListModel.smsEntries.map((r) => r.itemKey)).toEqual(['s:C2:弹性公网IP:2026-06'])
    // 条目形态完整：清单消费方依赖的字段齐全（字段级缺失即红）
    expect(Object.keys(viaListModel.recommendations[0])).toEqual([
      'itemKey', 'sourceType', 'channel', 'customerName', 'customerCode', 'productName', 'importMonths',
      'triggerType', 'lowScoreLt7Count', 'scenes', 'scoreBreakdown', 'quoteCount', 'reasonCount',
      'quotes', 'reasons', 'feedbackReasons', 'quoteSummary', 'reasonSummary', 'feedbackReasonSummary',
      'negativeFeedbackSummary', 'latestFeedbackAt', 'latestSurveyName', 'latestTouchpointPageName',
      'channels', 'recommendedReason', 'evidenceRecordIds', 'completed',
      'isKeyCustomer', 'isHighFrequency', 'isNegativeFeedback',
    ])
  })

  it('投诉回访非10分清单：直接断言条目键、形态与工单关查表', () => {
    expect(viaListModel.nonTenRecords.map((r) => r.itemKey)).toEqual(['c:TS-1001'])
    expect(Object.keys(viaListModel.nonTenRecords[0])).toEqual([
      'id', 'productName', 'originalTicketId', 'followUpTicketId', 'score', 'customerName', 'customerCode',
      'loginAccountName', 'dissatisfactionReason', 'importMonth', 'customerRequest', 'problemCause',
      'itemKey', 'sourceType',
    ])
    // 工单关查表生效：客户请求/问题原因来自工单记录
    expect(viaListModel.nonTenRecords[0].customerRequest).toContain('弹性公网IP')
  })

  it('基准断言：fixture 命中已知产出（防止两侧同空导致的假一致）', () => {
    expect(viaListModel.recommendations.length).toBeGreaterThanOrEqual(2)
    expect(viaListModel.nonTenRecords.length).toBeGreaterThanOrEqual(1)
    // 2026-12-20 设计 D7 修订：短信条目独立，不再并入「普通客户」官网条目（官网条目只剩 r3/r4）
    const normalEntry = viaListModel.recommendations.find((entry) => entry.customerName === '普通客户')
    expect(normalEntry.lowScoreLt7Count).toBe(2)
    expect(normalEntry).not.toHaveProperty('smsLowScoreCount')
  })

  it('返回形态：smsEntries 是独立的短信条目，与 recommendations 不重叠（B4，12-20 修订）', () => {
    // 返回值包含三个键，顺序固定
    expect(Object.keys(viaListModel)).toEqual(['recommendations', 'nonTenRecords', 'smsEntries'])
    // 短信 r5 单独成一条短信条目（channel 'sms'，键前缀 s:）；recommendations 只含官网条目
    expect(viaListModel.smsEntries).toHaveLength(1)
    expect(viaListModel.smsEntries[0].channel).toBe('sms')
    expect(viaListModel.smsEntries[0].itemKey.startsWith('s:')).toBe(true)
    expect(viaListModel.smsEntries[0].evidenceRecordIds).toEqual(['r5'])
    expect(viaListModel.recommendations.every((entry) => entry.channel === 'console')).toBe(true)
    // 两类条目键集合不相交
    const consoleKeys = new Set(viaListModel.recommendations.map((entry) => entry.itemKey))
    expect(viaListModel.smsEntries.some((entry) => consoleKeys.has(entry.itemKey))).toBe(false)
  })
})
