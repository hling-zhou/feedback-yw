import { describe, expect, it } from 'vitest'
import {
  clipPhraseV2,
  compactTextV2,
  detectImportSpikeMonth,
  foldSameWords,
  normalizeRootCauseText,
  painFragmentsV2,
  productShareRatio,
  productTokensOfV2,
  recordProblemKeyV2,
} from './normalize.js'

describe('V2 normalize 七口径（12-05 真库判据）', () => {
  describe('口径① 根因占位前缀剥离', () => {
    it('「工单未定位到…，仅记录…」整句丢（纯占位说明）', () => {
      expect(normalizeRootCauseText('工单未定位到具体问题原因，仅记录客户反馈信息')).toBe('')
    })
    it('「工单未定位到…，但涉及…」保留残留机制线索', () => {
      expect(normalizeRootCauseText('工单未定位到具体问题原因，但涉及客户配置变更后未生效')).toBe('但涉及客户配置变更后未生效')
    })
    it('裸占位词表全滤（自动归档/问题定位中/无、不涉及/客户未提供）', () => {
      for (const raw of ['待分析', '自动归档', '问题定位中', '无/不涉及', '客户未提供信息/授权', '无', '—', '-']) {
        expect(normalizeRootCauseText(raw)).toBe('')
      }
    })
    it('正常根因保留（句读边界 40 字）', () => {
      expect(normalizeRootCauseText('SDN 路由配置错误')).toBe('SDN 路由配置错误')
    })
  })

  describe('口径② journeyL1 不冒充问题类型', () => {
    it('三段回退链全空时如实为空——journeyL1 有值也不冒充', () => {
      const record = { problemType: '', feedbackReasonPrimary: '', feedbackReasonTexts: [], journeyL1: '使用中' }
      expect(recordProblemKeyV2(record)).toBe('')
    })
    it('problemType 优先', () => {
      expect(recordProblemKeyV2({ problemType: '退订', feedbackReasonPrimary: '降配', journeyL1: '使用中' })).toBe('退订')
    })
  })

  describe('口径③ 痛点 token 滤产品名', () => {
    it('含产品名词段的 4-8 字 token 不入列（弹性公网段命中即滤）', () => {
      const fragments = painFragmentsV2([
        { painPoint: '弹性公网带宽限速导致业务受损', product: '弹性公网IP' },
        { painPoint: '弹性公网带宽限速导致业务受损', product: '弹性公网IP' },
      ])
      // token 维度（4-8 字抽词）：含「弹性公网」段的 token 必须被滤
      // ——列表里凡长度 4-8 的行不得含产品名词段；
      // 短句维度（clipPhrase 整句）保留原文属正常（客户原话含产品名不是污染）
      for (const row of fragments) {
        if (row.name.length >= 4 && row.name.length <= 8) {
          expect(row.name.includes('弹性公网')).toBe(false)
        }
      }
      // 「弹性公网带宽限速」8 字 token（含产品段）确实存在过但被滤——
      // 旁证：纯产品段 token 若不被滤将以 count=2 入列，断言其不存在
      expect(fragments.some((row) => row.name === '弹性公网带宽限速')).toBe(false)
    })
    it('非产品 token 保留', () => {
      const fragments = painFragmentsV2([
        { painPoint: '带宽限速导致业务受损，请求提升', product: '弹性公网IP' },
        { painPoint: '带宽限速导致业务受损，请求提升', product: '弹性公网IP' },
      ])
      // clipPhrase(24) 句读边界：整句 15 字 < 24，保留整句形态
      expect(fragments.some((row) => row.name === '带宽限速导致业务受损，请求提升')).toBe(true)
    })
  })

  describe('口径⑤ 占同产品占比', () => {
    it('占比口径替代倍数', () => {
      const { ratioText, sparse } = productShareRatio(23, 187)
      expect(ratioText).toBe('12.3%')
      expect(sparse).toBe(false)
    })
    it('基数 <10 sparse（不显示误导性小基数占比）', () => {
      expect(productShareRatio(3, 8)).toEqual({ ratioText: '', sparse: true })
    })
  })

  describe('口径⑥ 导入尖峰月检测', () => {
    it('单月 ≥ 其余月均值 10 倍且占窗 ≥40% → 尖峰月', () => {
      const spike = detectImportSpikeMonth({ '2026-05': 100, '2026-06': 120, '2026-07': 110, '2026-08': 28386 })
      expect(spike).toBe('2026-08')
    })
    it('正常月分布不误报', () => {
      expect(detectImportSpikeMonth({ '2026-05': 100, '2026-06': 120, '2026-07': 110, '2026-08': 130 })).toBeNull()
    })
    it('占窗不足 40% 不算尖峰', () => {
      const counts = { '2026-05': 1000, '2026-06': 1000, '2026-07': 1000, '2026-08': 5000 }
      expect(detectImportSpikeMonth(counts)).toBeNull()
    })
  })

  describe('口径⑦ 标题同词折叠', () => {
    it('object/issue 互为子串 → 单段标签', () => {
      const { label } = foldSameWords({ object: '退订', context: '退订流程', issue: '退订' })
      expect(label).toBe('退订流程')
    })
    it('主折叠独立起作用：object/issue 互为子串、context 无冗余（守卫覆盖，防 context 分支代偿）', () => {
      // object='带宽' issue='带宽限速'：互为子串保长段；context='开通' 无冗余不折叠
      const { label, droppedWords } = foldSameWords({ object: '带宽', context: '开通', issue: '带宽限速' })
      expect(label).toBe('开通·带宽限速')
      expect(droppedWords).toEqual(['带宽'])
    })
    it('context 同词省略', () => {
      const { label } = foldSameWords({ object: '计费', context: '计费', issue: '重复扣费' })
      expect(label).toBe('计费·重复扣费')
    })
    it('全不同词不折叠', () => {
      const { label, droppedWords } = foldSameWords({ object: '计费', context: '续费窗口', issue: '重复扣费' })
      expect(label).toBe('计费·续费窗口·重复扣费')
      expect(droppedWords).toEqual([])
    })
  })

  describe('clipPhraseV2 句读边界', () => {
    it('limit 内有句读 → 在最近句读处截断（不在词中腰斩）', () => {
      const out = clipPhraseV2('这个问题很难说清楚。到底是什么导致的，需要进一步排查', 10)
      // 前 10 字「这个问题很难说清楚。」含句读「。」位 9 → 在句读处收尾
      expect(out).toBe('这个问题很难说清楚')
    })
    it('limit 内无句读 → 裸截但剥尾标点（兜底不报错）', () => {
      const out = clipPhraseV2('这个问题很难说清楚到底是什么导致的，需要进一步排查', 10)
      expect(out.length).toBeLessThanOrEqual(10)
      expect(out).toBe('这个问题很难说清楚到')
    })
    it('短文本原样', () => {
      expect(clipPhraseV2('短文本', 10)).toBe('短文本')
    })
  })
})
