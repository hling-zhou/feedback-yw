import React from 'react'

/**
 * 用后即评客户反馈分段换行（方案 1，12-19 拍板）。
 *
 * 客户反馈是一整段用「；」拼接的文本（生产方 callbackFollowupTables.js 的
 * buildQuestionnaireFollowupFeedback / buildCallbackNonTenFollowupFeedback）。
 * 抽屉里现在整段挤在一行，段名（7分以下分布：、反馈原因：…）混在正文中间。
 * 本组件只在**段名开头**换行；分布内部的「；」不换行。
 *
 * 段名清单对着生产方写，不凭样例猜：
 * - 官网问卷类：7分以下分布： / 反馈原因： / 【原话】
 * - 投诉回访：原工单编号： / 投诉整体服务评价： / 不满原因： / 客户请求内容： / 问题原因：
 *
 * 文本里没有任何已知段名开头时，原样输出，不做任何拆分。
 *
 * @param {object} props
 * @param {string} [props.text] 客户反馈全文
 * @param {string} [props.sourceLabel] 来源标签（如「官网评分类」）。有值时前置在首行；
 *   首行本身带段名时标签与段名之间用空格分隔。批次 A 不传（来源标签在 E4 接入）
 * @param {string} [props.className] 追加到最外层的类名
 */
export default function PostUseFeedbackText({ text, sourceLabel = '', className = '' }) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  const segments = splitFeedbackSegments(raw)
  const label = String(sourceLabel ?? '').trim()
  return (
    <div className={`whitespace-pre-wrap break-words ${className}`.trim()}>
      {label ? (
        <span className="mr-1 inline-flex rounded bg-ink-50 px-1.5 py-0.5 text-xs text-ink-600 align-middle">{label}</span>
      ) : null}
      {segments.map((segment, index) => (
        <React.Fragment key={index}>
          {index > 0 ? '\n' : null}
          {segment}
        </React.Fragment>
      ))}
    </div>
  )
}

/** 顺序即匹配优先级：更长的段名排在前面，避免短段名先命中把长段名切开。 */
const SEGMENT_PREFIXES = [
  '7分以下分布：',
  '反馈原因：',
  '【原话】',
  '原工单编号：',
  '投诉整体服务评价：',
  '不满原因：',
  '客户请求内容：',
  '问题原因：',
]

/**
 * 按段名开头把文本拆成段。只在「段名出现在行首或「；」之后」处断开，
 * 所以分布内部的「问卷*分数分*次数次；问卷*…」不会被拆开（它们后面跟的不是段名）。
 * @param {string} text
 * @returns {string[]}
 */
export function splitFeedbackSegments(text) {
  const value = String(text ?? '')
  if (!SEGMENT_PREFIXES.some((prefix) => value.includes(prefix))) return [value]
  const sorted = [...SEGMENT_PREFIXES].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(`(?:^|；)(${sorted.map(escapeRegExp).join('|')})`, 'g')
  const lines = []
  let last = 0
  for (const match of value.matchAll(pattern)) {
    const start = match.index + match[0].length - match[1].length
    if (start > last) lines.push(value.slice(last, start))
    last = start
  }
  lines.push(value.slice(last))
  // 第一段可能以「；」结尾（它原本是上一段的分隔符）——去掉
  return lines.map((line, index) => (index < lines.length - 1 ? line.replace(/；$/, '') : line)).filter(Boolean)
}

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
