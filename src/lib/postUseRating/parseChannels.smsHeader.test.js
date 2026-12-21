import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import {
  parseSmsChannelWorkbook,
  parseOfficialChannelWorkbook,
  normalizeSmsRows,
  normalizeConsoleScoreRows,
  normalizeCallbackRows,
  resolveSmsScore,
  SMS_SHEET_NAME,
  SMS_STATUS_HEADER,
  WEB_PRODUCT_HEADER,
  WEB_CALLBACK_TICKET_HEADER,
  WEB_SCORE_SHEET,
  WEB_OPTION_SHEET,
  WEB_CALLBACK_SHEET,
} from './parseChannels.js'

function sheetBuffer(sheets) {
  const wb = XLSX.utils.book_new()
  for (const [name, aoa] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name)
  }
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' })
}

function smsBuffer(aoa) {
  return sheetBuffer({ [SMS_SHEET_NAME]: aoa })
}

const HEADER = ['产品名称', SMS_STATUS_HEADER, '得分（加权）', '集团客户名称']
const MATCHED = ['弹性公网IP', '客户已反馈', '10', '甲公司']
const SKIPPED = ['云主机 ECS', '未反馈', '9', '乙公司']

describe('parseSmsChannelWorkbook header detection', () => {
  it('finds 调研结果状态 on the first row (xlsx without title rows)', () => {
    const parsed = parseSmsChannelWorkbook(smsBuffer([HEADER, MATCHED, SKIPPED]))
    expect(parsed.error).toBe('')
    expect(parsed.headers).toContain(SMS_STATUS_HEADER)
    expect(normalizeSmsRows(parsed.rows)).toEqual([
      expect.objectContaining({ productName: '弹性公网IP', score: 10, customerName: '甲公司' }),
    ])
  })

  it('still finds 调研结果状态 when it sits on the 3rd row (legacy xls layout)', () => {
    const parsed = parseSmsChannelWorkbook(
      smsBuffer([['短信渠道用后即评明细数据'], ['导出时间：2026-08'], HEADER, MATCHED, SKIPPED]),
    )
    expect(parsed.headers).toContain(SMS_STATUS_HEADER)
    expect(normalizeSmsRows(parsed.rows)).toHaveLength(1)
    expect(normalizeSmsRows(parsed.rows)[0].productName).toBe('弹性公网IP')
  })

  it('finds 调研结果状态 below extra title rows', () => {
    const parsed = parseSmsChannelWorkbook(
      smsBuffer([
        ['标题'],
        ['说明'],
        ['导出信息'],
        HEADER,
        MATCHED,
        ['虚拟私有云', '客户已反馈', '8', '丙公司'],
      ]),
    )
    expect(normalizeSmsRows(parsed.rows).map((row) => row.productName)).toEqual([
      '弹性公网IP',
      '虚拟私有云',
    ])
  })
})

const WEB_SCORE_HEADER = [WEB_PRODUCT_HEADER, '得分', '集团客户名称', '填答时间']
const WEB_SCORE_ROW = ['弹性公网IP', '9', '甲公司', '2026-08-01 10:00:00']

describe('parseOfficialChannelWorkbook header detection', () => {
  it('finds 产品名 on the first row', () => {
    const parsed = parseOfficialChannelWorkbook(
      sheetBuffer({
        [WEB_SCORE_SHEET]: [WEB_SCORE_HEADER, WEB_SCORE_ROW],
        [WEB_CALLBACK_SHEET]: [['回访工单编号', '是否回访成功'], ['T1', '是']],
      }),
    )
    expect(parsed.error).toBe('')
    expect(parsed.score?.headers).toContain(WEB_PRODUCT_HEADER)
    expect(normalizeConsoleScoreRows(parsed.score?.rows || [])).toEqual([
      expect.objectContaining({ productName: '弹性公网IP', score: 9 }),
    ])
  })

  it('finds 产品名 below title rows on 评分类', () => {
    const parsed = parseOfficialChannelWorkbook(
      sheetBuffer({
        [WEB_SCORE_SHEET]: [['官网评分类'], ['导出时间'], WEB_SCORE_HEADER, WEB_SCORE_ROW],
        [WEB_OPTION_SHEET]: [['选项类'], [WEB_PRODUCT_HEADER, '题型', '客户回答'], ['云主机 ECS', '评分题', '10']],
      }),
    )
    expect(parsed.score?.headers).toContain(WEB_PRODUCT_HEADER)
    expect(normalizeConsoleScoreRows(parsed.score?.rows || [])).toHaveLength(1)
    expect(parsed.option?.headers).toContain(WEB_PRODUCT_HEADER)
    expect(parsed.option?.rows[0][WEB_PRODUCT_HEADER]).toBe('云主机 ECS')
  })

  it('finds 回访工单编号 below title rows on 投诉处理-电话回访', () => {
    const parsed = parseOfficialChannelWorkbook(
      sheetBuffer({
        [WEB_CALLBACK_SHEET]: [
          ['投诉处理-电话回访'],
          ['导出时间：2026-08'],
          [
            WEB_CALLBACK_TICKET_HEADER,
            '是否回访成功',
            '具体投诉产品',
            '请您对本次投诉的整体服务情况进行评价',
          ],
          ['T1', '是', '弹性公网IP', '10'],
        ],
      }),
    )
    expect(parsed.callback?.headers).toContain(WEB_CALLBACK_TICKET_HEADER)
    expect(normalizeCallbackRows(parsed.callback?.rows || [])).toEqual([
      expect.objectContaining({ followUpTicketId: 'T1', productName: '弹性公网IP', score: 10 }),
    ])
  })
})

// 2026-12-19 批次 B0：短信得分兜底规则（设计文档「短信分数」节，12-18 拍板）。
// 表头经真实 xlsx 解析链路生成：五个重名的「得分」列由 sheetToRows 改名为 得分 / 得分_2 ~ 得分_5。
const SMS_SCORE_HEADER = ['产品名称', SMS_STATUS_HEADER, '得分（加权）', '得分', '得分', '得分', '得分', '得分', '集团客户名称']

/** @param {string[]} cells */
function smsScoreRow(...cells) {
  const parsed = parseSmsChannelWorkbook(smsBuffer([SMS_SCORE_HEADER, cells]))
  expect(parsed.error).toBe('')
  return normalizeSmsRows(parsed.rows)
}

describe('短信得分兜底（加权列空白时取五题均值）', () => {
  it('加权列有值 → 用加权分，不读五题列', () => {
    const rows = smsScoreRow('弹性公网IP', '客户已反馈', '9.7', '10', '9', '9', '8', '5', '甲公司')
    expect(rows).toHaveLength(1)
    expect(rows[0].score).toBe(9.7)
  })

  it('加权列空白、五列全有 → 取五列均值', () => {
    const rows = smsScoreRow('弹性公网IP', '客户已反馈', '', '10', '8', '6', '8', '8', '甲公司')
    expect(rows).toHaveLength(1)
    expect(rows[0].score).toBe(8)
  })

  it('加权列空白、只有 2 列有值 → 按这 2 列平均', () => {
    const rows = smsScoreRow('弹性公网IP', '客户已反馈', '', '', '9', '', '', '6', '甲公司')
    expect(rows).toHaveLength(1)
    expect(rows[0].score).toBe(7.5)
  })

  it('加权列空白、五列全空 → 该行不入库', () => {
    expect(smsScoreRow('弹性公网IP', '客户已反馈', '', '', '', '', '', '', '甲公司')).toHaveLength(0)
  })

  it('均值保留两位小数（与加权分口径一致）', () => {
    expect(resolveSmsScore({ 得分: '10', 得分_2: '9', 得分_3: '9' })).toBe(9.33)
    expect(resolveSmsScore({ 得分: '10', 得分_2: '9', 得分_3: '', 得分_4: '', 得分_5: '' })).toBe(9.5)
  })

  it('旧表头（只有一列「得分」、无加权列）→ 仍用该列，行为与改动前一致', () => {
    expect(resolveSmsScore({ 得分: '8' })).toBe(8)
    expect(resolveSmsScore({ 得分: '' })).toBeNull()
  })
})
