// commit 消息闸门守卫测试（12-12）——scripts/commitMsgGate.mjs 的红绿自证。
// 覆盖：正例（09218ba 混排形态）、四类历史失误形态（纯【】死路 / 零标签 /
// body 超行 / 行超宽）、收录断言通道（注入 collectFn）、豁免通道（skip trailer、
// docs type）。hook 侧是薄壳不测（pre-commit 先例同构）。
import { describe, it, expect } from 'vitest'
import { runCommitMsgGate, parseCommitMessage, extractLabels, isCollectExempt } from './commitMsgGate.mjs'

describe('commit 消息闸门', () => {
  it('正例：09218ba 混排标准形态过闸（真实收录链）', () => {
    const raw = [
      'fix(workbench): 【洞察工作台】【性能优化】用后即评整月拉取 47.6s 修到秒级',
      '',
      '现象：整月 25 页拉取实测 47.6s。',
      '修复：新增复合索引免全窗排序。',
    ].join('\n')
    const r = runCommitMsgGate(raw)
    expect(r.violations).toEqual([])
  })

  it('拦截：纯【】开头格式（whats-new 收录死路）', () => {
    const raw = '【洞察工作台】【性能优化】用后即评整月拉取慢修复'
    const r = runCommitMsgGate(raw)
    expect(r.violations.some(v => v.includes('Conventional 前缀'))).toBe(true)
  })

  it('拦截：Conventional 但零【】标签', () => {
    const raw = 'fix(workbench): 用后即评整月拉取慢修复'
    const r = runCommitMsgGate(raw)
    expect(r.violations.some(v => v.includes('零【】标签'))).toBe(true)
  })

  it('拦截：body 超 8 行（空行也数）', () => {
    const lines = ['fix(workbench): 【洞察工作台】【性能优化】说明', '']
    for (let i = 0; i < 9; i += 1) lines.push(`第 ${i + 1} 行说明`)
    const r = runCommitMsgGate(lines.join('\n'))
    expect(r.violations.some(v => v.includes('body 10 行 > 8'))).toBe(true)
  })

  it('拦截：body 单行超 72 码点', () => {
    const longLine = '很长的说明'.repeat(20)
    const raw = `fix(workbench): 【洞察工作台】【性能优化】说明\n\n${longLine}`
    const r = runCommitMsgGate(raw)
    expect(r.violations.some(v => v.includes('码点 > 72'))).toBe(true)
  })

  it('拦截：标题超 72 码点 / 标签后超 40 字', () => {
    const long = '功能说明很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长还更长'
    const raw = `fix(workbench): 【洞察工作台】【性能优化】${long}`
    const r = runCommitMsgGate(raw)
    expect(r.violations.some(v => v.includes('标题整行'))).toBe(true)
    expect(r.violations.some(v => v.includes('标签后'))).toBe(true)
  })

  it('收录断言：feat/fix 命中但收录链返回 null → 拦截（注入假 collectFn）', () => {
    const raw = 'fix(storage): 【反馈库】【数据修复】清理重复索引'
    const r = runCommitMsgGate(raw, { collectFn: () => null })
    expect(r.violations.some(v => v.includes('[收录]'))).toBe(true)
  })

  it('豁免：Changelog: skip trailer 不做收录断言', () => {
    const raw = 'fix(storage): 【反馈库】【重构】全局改名\n\nChangelog: skip'
    const r = runCommitMsgGate(raw, { collectFn: () => { throw new Error('不应被调用') } })
    expect(r.violations.some(v => v.includes('[收录]'))).toBe(false)
  })

  it('豁免：docs type 天然不收录，不误伤文档登记提交', () => {
    const raw = 'docs(conventions): 12-12 commit 混排标准形态拍板入库'
    const r = runCommitMsgGate(raw, { collectFn: () => { throw new Error('不应被调用') } })
    expect(r.violations.filter(v => v.includes('[收录]'))).toEqual([])
  })

  it('scope 断言：已登记 scope（含合法 other 映射，如 whats-new）不拦', () => {
    const raw = 'fix(whats-new): 【更新动态】【功能增强】说明'
    const r = runCommitMsgGate(raw)
    expect(r.violations.filter(v => v.includes('SCOPE_TO_MODULE'))).toEqual([])
  })

  it('scope 断言：未登记 scope 拦截（早期信号）', () => {
    const raw = 'fix(storage): 【反馈库】【数据修复】说明'
    const r = runCommitMsgGate(raw)
    expect(r.violations.some(v => v.includes('未登记 SCOPE_TO_MODULE'))).toBe(true)
  })
})

describe('辅助函数', () => {
  it('parseCommitMessage：subject 与 body 分离、分隔空行计入行数', () => {
    const { subject, bodyLines } = parseCommitMessage('fix(a): 【B】说明\n\n第1行\n第2行')
    expect(subject).toBe('fix(a): 【B】说明')
    // 分隔空行保留（空行也数口径）；尾随换行剥除
    expect(bodyLines).toEqual(['', '第1行', '第2行'])
  })

  it('extractLabels：双标签提取有序', () => {
    expect(extractLabels('fix(a): 【B】【C】说明')).toEqual(['B', 'C'])
  })

  it('isCollectExempt：skip/hidden trailer 与非收录 type 判定', () => {
    expect(isCollectExempt('fix(a): 【B】x', 'Changelog: skip')).toBe(true)
    expect(isCollectExempt('fix(a): 【B】x', 'Changelog: hidden')).toBe(true)
    expect(isCollectExempt('docs(a): x', '')).toBe(true)
    expect(isCollectExempt('fix(a): 【B】x', '')).toBe(false)
  })
})
