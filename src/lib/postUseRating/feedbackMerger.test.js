import { describe, expect, it } from 'vitest'
import { mergeWebSurveyRecords } from './feedbackMerger.js'

// 官网行与选项行合并（2026-12-19 设计 D32）。用例编号对应实施计划 C2。

/**
 * @param {string} id
 * @param {Record<string, unknown>} [over]
 */
function rec(id, over = {}) {
  return {
    id,
    dataSourceType: 'post_use_rating',
    channel: 'console',
    productName: '弹性公网IP',
    customerName: '测试客户甲',
    customerCode: 'C001',
    ratingScore: 6,
    importMonth: '2026-06',
    createdAt: '2026-06-10 10:00:00',
    surveyName: '控制台用后即评',
    commentText: '官网原话',
    feedbackReasonTexts: ['功能有缺失'],
    ...over
  }
}

const optionRow = (id, over = {}) =>
  rec(id, {
    channel: 'option',
    ratingScore: undefined,
    feedbackReasonTexts: [],
    surveyName: '新版退订页问卷',
    commentText: '',
    ...over,
  })

describe('mergeWebSurveyRecords', () => {
  it('① 成对的官网行与选项行输出 1 条，两个 id 都保留；分数、反馈原因、反馈文字、问卷名取官网行', () => {
    const merged = mergeWebSurveyRecords([
      rec('q1'),
      optionRow('o1'),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0].sourceRecordIds).toEqual(['q1', 'o1'])
    expect(merged[0].id).toBe('q1')
    expect(merged[0].channel).toBe('console')
    expect(merged[0].ratingScore).toBe(6)
    expect(merged[0].feedbackReasonTexts).toEqual(['功能有缺失'])
    expect(merged[0].commentText).toBe('官网原话')
    expect(merged[0].surveyName).toBe('控制台用后即评')
    // 问卷场景成对时为「使用、退订」
    expect(merged[0].scene).toBe('使用、退订')
  })

  it('② 只有官网行输出 1 条，不带合并场景', () => {
    const merged = mergeWebSurveyRecords([rec('q1')])
    expect(merged).toHaveLength(1)
    expect(merged[0].sourceRecordIds).toEqual(['q1'])
    expect(merged[0].scene).toBeUndefined()
  })

  it('③ 只有选项行输出 1 条，分数为空', () => {
    const merged = mergeWebSurveyRecords([optionRow('o1')])
    expect(merged).toHaveLength(1)
    expect(merged[0].sourceRecordIds).toEqual(['o1'])
    expect(merged[0].channel).toBe('option')
    expect(merged[0].ratingScore).toBeUndefined()
    expect(merged[0].surveyName).toBe('新版退订页问卷')
  })

  it('④ 同一秒不同客户不合并', () => {
    const merged = mergeWebSurveyRecords([
      rec('q1', { customerName: '客户甲', customerCode: 'C001' }),
      optionRow('o1', { customerName: '客户乙', customerCode: 'C002' }),
    ])
    expect(merged).toHaveLength(2)
    expect(merged.map((item) => item.sourceRecordIds)).toEqual([['q1'], ['o1']])
  })

  it('⑤ 同一秒不同产品不合并', () => {
    const merged = mergeWebSurveyRecords([
      rec('q1', { productName: '弹性公网IP' }),
      optionRow('o1', { productName: '共享带宽' }),
    ])
    expect(merged).toHaveLength(2)
  })

  it('同一秒不同月份不合并', () => {
    const merged = mergeWebSurveyRecords([
      rec('q1', { importMonth: '2026-06' }),
      optionRow('o1', { importMonth: '2026-07' }),
    ])
    expect(merged).toHaveLength(2)
  })

  it('短信等其他渠道不参与合并，原样透传；输出保持输入相对顺序', () => {
    const sms = rec('s1', { channel: 'sms' })
    const merged = mergeWebSurveyRecords([rec('q1'), sms, optionRow('o1'), rec('q2', { createdAt: '2026-06-11 09:00:00' })])
    expect(merged).toHaveLength(3)
    // 选项行 o1 并入它前面的官网行 q1；短信原样；q2 独立
    expect(merged[0].sourceRecordIds).toEqual(['q1', 'o1'])
    expect(merged[1]).toBe(sms)
    expect(merged[2].sourceRecordIds).toEqual(['q2'])
  })

  it('输入为空或含非数组时返回空数组', () => {
    expect(mergeWebSurveyRecords([])).toEqual([])
    expect(mergeWebSurveyRecords(undefined)).toEqual([])
  })
})
