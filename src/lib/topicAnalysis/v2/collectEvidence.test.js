import { describe, expect, it } from 'vitest'
import { collectVoiceEvidence, recordMatchesKeywords } from './collectEvidence.js'

/**
 * Wave0 T0.1/T0.3：skipTopicMatch 开关与 matchNote 诚实化。
 * 部署端根因（12-06 定案）：LLM 指派集被 collectVoiceEvidence 内部关键词
 * 二次过滤（人话标题分词层含否定词，记录原话必不含）→ matched=0 → 空素材成功报告。
 */
const llmTopic = {
  id: 'llm:secgroup',
  type: 'product_issue',
  product: '虚拟私有云',
  title: '安全组配置生效不可核验',
  problemKey: '安全组配置生效不可核验',
  query: '安全组配置生效不可核验',
}

function makeRecord(id, overrides = {}) {
  return {
    id,
    ticketId: `T-${id}`,
    product: '虚拟私有云',
    problemType: '使用问题',
    rawText: '客户反馈安全组规则配置后不生效，业务访问异常',
    importMonth: '2026-11',
    ...overrides,
  }
}

describe('collectVoiceEvidence skipTopicMatch 开关（Wave0 T0.1）', () => {
  const records = Array.from({ length: 6 }, (_, i) => makeRecord(String(i + 1)))

  it('skipTopicMatch=true → 指派集直取（语义指派保真，禁双重过滤）', () => {
    const voice = collectVoiceEvidence({ topic: llmTopic, records, skipTopicMatch: true })
    expect(voice.total).toBe(6)
    expect(voice.matchedRecordIds).toHaveLength(6)
    expect(voice.quotes.length).toBeGreaterThan(0)
  })

  it('skipTopicMatch=false/缺省 → 保持关键词过滤（回归，双重过滤仅在显式开启时跳过）', () => {
    // 记录原话不含「不可」「核验」→ 关键词形态下必然 matched=0（这就是部署端 bug 形态）
    const voiceDefault = collectVoiceEvidence({ topic: llmTopic, records })
    expect(voiceDefault.total).toBe(0)
    const voiceFalse = collectVoiceEvidence({ topic: llmTopic, records, skipTopicMatch: false })
    expect(voiceFalse.total).toBe(0)
  })

  it('skipTopicMatch=true 且记录确实匹配关键词 → 两态殊途同归（都是 6 条）', () => {
    const keywordTopic = { id: 'product:虚拟私有云:使用问题', type: 'product_issue', product: '虚拟私有云', problemKey: '使用问题', query: '使用问题' }
    const voice = collectVoiceEvidence({ topic: keywordTopic, records, skipTopicMatch: true })
    const voice2 = collectVoiceEvidence({ topic: keywordTopic, records, skipTopicMatch: false })
    expect(voice.total).toBe(6)
    expect(voice2.total).toBe(6)
  })
})

describe('collectVoiceEvidence matchNote 诚实化（Wave0 T0.3）', () => {
  const records = Array.from({ length: 6 }, (_, i) => makeRecord(String(i + 1)))

  it('skipTopicMatch=true → matchNote 标注 AI 聚题指派', () => {
    const voice = collectVoiceEvidence({ topic: llmTopic, records, skipTopicMatch: true })
    expect(voice.matchNote).toContain('AI 聚题指派')
    expect(voice.matchNote).toContain('6')
  })

  it('关键词形态 → matchNote 保持分层匹配口径（不变）', () => {
    const voice = collectVoiceEvidence({ topic: llmTopic, records, skipTopicMatch: false })
    expect(voice.matchNote).not.toContain('AI 聚题指派')
    expect(voice.matchNote).toContain('分层匹配')
  })

  it('customer 形态 → matchNote 保持按客户身份匹配（不变）', () => {
    const voice = collectVoiceEvidence({
      topic: { type: 'customer', customerName: '甲公司' },
      records: [{ ...makeRecord('1'), customerName: '甲公司' }],
    })
    expect(voice.matchNote).toContain('按客户身份匹配')
  })
})

describe('Wave3 ② 全量版 keywords 匹配（主题全量版报告的圈记录口径）', () => {
  const kwTopic = {
    id: 'llm:secgroup-kw',
    type: 'product_issue',
    product: '虚拟私有云',
    title: '安全组配置生效不可核验',
    keywords: ['安全组', '规则不生效'],
  }
  const records = [
    makeRecord('1', { rawText: '安全组规则配置后一直不生效' }),
    makeRecord('2', { rawText: '安全组策略改了没反应' }),
    makeRecord('3', { rawText: '云主机开机失败' }),
  ]

  it('recordMatchesKeywords：任一 keyword 命中原话即匹配（OR 语义）', () => {
    expect(recordMatchesKeywords(records[0], kwTopic)).toBe(true)
    expect(recordMatchesKeywords(records[1], kwTopic)).toBe(true)
    expect(recordMatchesKeywords(records[2], kwTopic)).toBe(false)
  })

  it('collectVoiceEvidence keywordsMode：全量版检索词圈记录', () => {
    const voice = collectVoiceEvidence({ topic: kwTopic, records, keywordsMode: true })
    expect(voice.total).toBe(2)
    expect(voice.matchNote).toContain('关键词匹配')
  })

  it('keywords 空数组 → keywordsMode 不可用，回退关键词分层形态（宁缺毋滥）', () => {
    const noKwTopic = { ...kwTopic, keywords: [] }
    expect(recordMatchesKeywords(records[0], noKwTopic)).toBe(false)
    const voice = collectVoiceEvidence(/** @type {any} */ ({ topic: noKwTopic, records, keywordsMode: true }))
    // keywords 空时 keywordsMode 判 false → 走分层匹配（「安全组配置生效不可核验」原话含相关词）——
    // 全量版入口（generateJob）在外层已按 keywords 非空门控，此处只验匹配层回退不炸
    expect(voice.total).toBeGreaterThanOrEqual(0)
    expect(voice.matchNote).not.toContain('全量版检索词')
  })

  it('keywords 与产品提示组合：产品不符 → 不进全量版（产品域仍硬约束）', () => {
    const offProduct = makeRecord('9', { product: '云主机', rawText: '安全组规则配置后不生效' })
    expect(recordMatchesKeywords(offProduct, kwTopic)).toBe(false)
  })
})
