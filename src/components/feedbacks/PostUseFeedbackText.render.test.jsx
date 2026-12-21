// @vitest-environment jsdom
/**
 * PostUseFeedbackText 分段换行渲染测试（方案 1，批次 A1）。
 * 断言的是 DOM 里的真实文本节点与换行符（whitespace-pre-wrap 下 \n 即换行），
 * 不是源码字符串。
 */
import { describe, expect, it } from 'vitest'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import PostUseFeedbackText, { splitFeedbackSegments } from './PostUseFeedbackText.jsx'

const WEB_TEXT = '7分以下分布：问卷A*6分*1次；问卷B*5分*2次；反馈原因：功能有缺失（1）；【原话】页面加载太慢'
const CALLBACK_TEXT = '原工单编号：T-001；投诉整体服务评价：8；不满原因：处理周期长；客户请求内容：无法绑定弹性公网IP；问题原因：配置入口缺失'

describe('PostUseFeedbackText', () => {
  it('首行标签只出现一次：有 sourceLabel 时标签在最前，且段内不重复', () => {
    const html = renderToStaticMarkup(<PostUseFeedbackText text={WEB_TEXT} sourceLabel="官网评分类" />)
    expect(html.match(/官网评分类/g)).toHaveLength(1)
    expect(html.indexOf('官网评分类')).toBeLessThan(html.indexOf('7分以下分布：'))
  })

  it('按段名换行：官网类三段各占一行', () => {
    const html = renderToStaticMarkup(<PostUseFeedbackText text={WEB_TEXT} />)
    const text = decodeHtml(stripTags(html))
    expect(text).toBe('7分以下分布：问卷A*6分*1次；问卷B*5分*2次\n反馈原因：功能有缺失（1）\n【原话】页面加载太慢')
  })

  it('分布内的「；」不换行', () => {
    const lines = splitFeedbackSegments(WEB_TEXT)
    expect(lines).toHaveLength(3)
    expect(lines[0]).toBe('7分以下分布：问卷A*6分*1次；问卷B*5分*2次')
  })

  it('投诉回访类五个段名各占一行', () => {
    const lines = splitFeedbackSegments(CALLBACK_TEXT)
    expect(lines).toEqual([
      '原工单编号：T-001',
      '投诉整体服务评价：8',
      '不满原因：处理周期长',
      '客户请求内容：无法绑定弹性公网IP',
      '问题原因：配置入口缺失',
    ])
  })

  it('无【原话】段时不显示该行', () => {
    const html = renderToStaticMarkup(<PostUseFeedbackText text="7分以下分布：问卷A*6分*1次；反馈原因：功能有缺失" />)
    expect(html).not.toContain('【原话】')
    const text = decodeHtml(stripTags(html))
    expect(text).toBe('7分以下分布：问卷A*6分*1次\n反馈原因：功能有缺失')
  })

  it('文本里没有已知段名时原样输出，不拆分', () => {
    expect(splitFeedbackSegments('随便一句话；中间有分号；不在段名前')).toEqual(['随便一句话；中间有分号；不在段名前'])
  })

  it('空文本不渲染任何内容', () => {
    expect(renderToStaticMarkup(<PostUseFeedbackText text="" />)).toBe('')
    expect(renderToStaticMarkup(<PostUseFeedbackText text="   " />)).toBe('')
  })
})

/** @param {string} html */
function stripTags(html) {
  return html.replace(/<[^>]+>/g, '')
}

/** @param {string} text */
function decodeHtml(text) {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
}
