/**
 * 来源记录展开列表（2026-12-19 设计 §3.2 方案 2，批次 E3）。
 * 真渲染（renderToStaticMarkup，node 环境）：
 *   ① sourceRecordIds 为空 → 显示「该记录没有来源记录信息」且不请求接口；
 *   ② 有 id 但默认收起 → 渲染折叠面板头、不请求接口（展开才请求）；
 *   ③ 三组各自成组、组头带条数；空组不渲染；
 *   ④ 各组列头与设计一致；官网组每行标渠道；空值格留空。
 */
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import PostUseSourceRecordList, { PostUseSourceRecordGroups } from './PostUseSourceRecordList.jsx'

const fetchMock = vi.fn()
vi.mock('../../lib/postUseSourceRecordClient.js', () => ({
  resolvePostUseSourceRecords: (...args) => fetchMock(...args),
}))

const text = (html) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|')

/** 三组各一条的分组数据（服务端 buildSourceRecordGroups 的输出形态） */
const groups = /** @type {any[]} */ ([
  {
    sourceType: 'questionnaire',
    records: [
      { id: 'w1', sourceRecordIds: ['w1', 'o1'], channel: 'console', surveyName: '控制台评分', createdAt: '2026-10-01 09:00:00', feedbackReasons: ['卡顿'], scene: '使用、退订', sourceProductName: '共享带宽', followUpTicketId: '', originalTicketId: '', lowScoreReason: '' },
    ],
  },
  {
    sourceType: 'callback',
    records: [
      { id: 'c1', sourceRecordIds: ['c1'], channel: 'callback', surveyName: '', createdAt: '', feedbackReasons: [], scene: '', sourceProductName: '弹性公网IP', followUpTicketId: 'FH-1', originalTicketId: 'GD-1', lowScoreReason: '处理慢' },
    ],
  },
  {
    sourceType: 'sms',
    records: [
      { id: 's1', sourceRecordIds: ['s1'], channel: 'sms', surveyName: '', createdAt: '2026-10-02 08:00:00', feedbackReasons: ['太贵'], scene: '使用', sourceProductName: '', followUpTicketId: '', originalTicketId: '', lowScoreReason: '' },
    ],
  },
])

describe('PostUseSourceRecordList（来源记录展开列表，E3）', () => {
  it('① sourceRecordIds 为空 / 缺失 → 显示「该记录没有来源记录信息」，不请求接口', () => {
    for (const ids of [undefined, [], [''], ['  ']]) {
      const html = renderToStaticMarkup(createElement(PostUseSourceRecordList, { sourceRecordIds: ids }))
      expect(html).toContain('该记录没有来源记录信息')
      // 空态只渲染一行提示，不渲染折叠面板
      expect(html).not.toContain('ant-collapse')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('② 有 id 但默认收起 → 渲染折叠面板头「来源记录」与 id 数，SSR 不触发请求', () => {
    const html = renderToStaticMarkup(createElement(PostUseSourceRecordList, { sourceRecordIds: ['w1', 'o1', 'c1'] }))
    expect(html).toContain('来源记录')
    expect(text(html)).toContain('3 条')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('③ 三组各自成组、组头带来源名与条数；空组不渲染', () => {
    const html = renderToStaticMarkup(createElement(PostUseSourceRecordGroups, { groups }))
    const flat = text(html)
    expect(flat).toContain('官网问卷类')
    expect(flat).toContain('投诉回访非10分')
    expect(flat).toContain('短信渠道')
    expect(flat).toContain('1 条')
    // 只有短信一组时，不出官网、投诉回访组
    const smsOnly = text(renderToStaticMarkup(createElement(PostUseSourceRecordGroups, { groups: [groups[2]] })))
    expect(smsOnly).toContain('短信渠道')
    expect(smsOnly).not.toContain('官网问卷类')
    expect(smsOnly).not.toContain('投诉回访非10分')
    // 空数组不渲染任何组
    expect(text(renderToStaticMarkup(createElement(PostUseSourceRecordGroups, { groups: [] })))).not.toContain('条')
  })

  it('④ 各组列头与设计一致；官网组每行标渠道；空值格留空', () => {
    const flat = text(renderToStaticMarkup(createElement(PostUseSourceRecordGroups, { groups })))
    // 官网：问卷名 / 填答时间 / 反馈原因 / 产品规格 + 渠道标签
    for (const header of ['渠道', '问卷名', '填答时间', '反馈原因', '产品规格']) expect(flat).toContain(header)
    expect(flat).toContain('官网评分类')
    expect(flat).toContain('控制台评分')
    expect(flat).toContain('共享带宽')
    // 投诉回访：回访工单编号 / 原工单编号 / 不满原因
    for (const header of ['回访工单编号', '原工单编号', '不满原因']) expect(flat).toContain(header)
    expect(flat).toContain('FH-1')
    expect(flat).toContain('GD-1')
    expect(flat).toContain('处理慢')
    // 短信：问卷场景 / 客户回复时间
    for (const header of ['问卷场景', '客户回复时间']) expect(flat).toContain(header)
    expect(flat).toContain('使用')
    expect(flat).toContain('太贵')
    // 反馈原因为空的投诉回访行：不满原因有值、反馈原因列不出现在该组
    expect(flat).not.toContain('undefined')
    expect(flat).not.toContain('null')
  })
})
