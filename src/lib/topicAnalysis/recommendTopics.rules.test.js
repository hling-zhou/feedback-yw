import { describe, expect, it } from 'vitest'
import {
  applyUnresolvedOverlay,
  buildClusterRepresentatives,
  buildLlmTopicCard,
  compactRecommendCardsForCache,
  isDirtyCustomerName,
  recommendTopics,
} from './recommendTopics.js'

function ticket(overrides = {}) {
  return {
    id: 'r1',
    ticketId: 'T-1',
    dataSourceType: 'complaint_ticket',
    product: '弹性公网IP',
    problemType: '带宽限速',
    importMonth: '2026-08',
    sourceColumns: { 集团名称: '甲公司', 集团客户编码: 'C001' },
    ...overrides,
  }
}

describe('recommendTopics rules', () => {
  it('skips placeholder problem keys for product and common cards', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 'a1', product: '弹性公网IP', problemType: '无/不涉及' }),
        ticket({ id: 'a2', product: '弹性公网IP', problemType: '无/不涉及' }),
        ticket({ id: 'a3', product: '云主机', problemType: '其他' }),
        ticket({ id: 'a4', product: '云主机', problemType: '其他' }),
        ticket({ id: 'a5', product: '弹性公网IP', problemType: '其他' }),
        ticket({ id: 'ok1', problemType: '退订' }),
        ticket({ id: 'ok2', product: '云主机', problemType: '退订' }),
        ticket({ id: 'ok3', product: '云主机', problemType: '退订' }),
      ],
    })
    expect(cards.some((card) => /无\/不涉及|其他/.test(card.title))).toBe(false)
    expect(cards.some((card) => card.title.includes('退订'))).toBe(true)
  })

  it('skips phone and placeholder customer names without a code, but keeps YDY_ accounts', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({
          id: 'p1',
          customerName: '13800138000',
          customerCode: '',
          sourceColumns: { 集团名称: '13800138000' },
          importMonth: '2026-08',
        }),
        ticket({
          id: 'p2',
          customerName: '13800138000',
          customerCode: '',
          sourceColumns: { 集团名称: '13800138000' },
          importMonth: '2026-07',
        }),
        ticket({
          id: 'n1',
          customerName: '无/不涉及',
          customerCode: '',
          sourceColumns: { 集团名称: '无/不涉及' },
        }),
        ticket({
          id: 'n2',
          customerName: '无/不涉及',
          customerCode: '',
          sourceColumns: { 集团名称: '无/不涉及' },
        }),
        ticket({
          id: 'y1',
          customerName: 'YDY_abc001',
          customerCode: '',
          sourceColumns: { 集团名称: 'YDY_abc001' },
          sentiment: 'negative',
        }),
        ticket({
          id: 'y2',
          customerName: 'YDY_abc001',
          customerCode: '',
          sourceColumns: { 集团名称: 'YDY_abc001' },
          sentiment: 'negative',
        }),
      ],
    })
    expect(isDirtyCustomerName('13800138000')).toBe(true)
    expect(isDirtyCustomerName('YDY_abc001')).toBe(false)
    expect(cards.some((card) => card.title.includes('13800138000'))).toBe(false)
    expect(cards.some((card) => card.title.includes('无/不涉及'))).toBe(false)
    expect(cards.some((card) => card.title.includes('YDY_abc001'))).toBe(true)
  })

  it('still groups by customer code when the display name is a phone number', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({
          id: 'c1',
          customerName: '13900001111',
          customerCode: 'G-9',
          sourceColumns: { 集团名称: '13900001111', 集团客户编码: 'G-9' },
        }),
        ticket({
          id: 'c2',
          customerName: '13900001111',
          customerCode: 'G-9',
          sourceColumns: { 集团名称: '13900001111', 集团客户编码: 'G-9' },
        }),
      ],
    })
    expect(cards.some((card) => card.type === 'customer' && card.customerCode === 'G-9')).toBe(true)
  })

  it('placeholder customer CODE (无/不涉及) must not form a customer group (12-05 生产实证红绿)', () => {
    // 事故形态：编码列填占位值「无/不涉及」（非空）→ 绕过旧检查（旧检查仅在编码
    // 缺失时查名称脏值）→ 368 条互不相关记录归到假客户名下成垃圾专题。
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({
          id: 'p1',
          customerName: '无/不涉及',
          customerCode: '无/不涉及',
          sourceColumns: { 集团名称: '无/不涉及', 集团客户编码: '无/不涉及' },
          sentiment: 'negative',
        }),
        ticket({
          id: 'p2',
          customerName: '无/不涉及',
          customerCode: '无/不涉及',
          sourceColumns: { 集团名称: '无/不涉及', 集团客户编码: '无/不涉及' },
          sentiment: 'negative',
        }),
        ticket({
          id: 'p3',
          customerName: '无/不涉及',
          customerCode: '无/不涉及',
          sourceColumns: { 集团名称: '无/不涉及', 集团客户编码: '无/不涉及' },
          sentiment: 'negative',
        }),
        // 对照组：真实客户不受影响
        ticket({
          id: 'r1',
          customerName: '某科技公司',
          customerCode: 'C-real',
          sourceColumns: { 集团名称: '某科技公司', 集团客户编码: 'C-real' },
          sentiment: 'negative',
        }),
        ticket({
          id: 'r2',
          customerName: '某科技公司',
          customerCode: 'C-real',
          sourceColumns: { 集团名称: '某科技公司', 集团客户编码: 'C-real' },
          sentiment: 'negative',
        }),
      ],
    })
    expect(cards.some((card) => card.type === 'customer' && /无\/不涉及/.test(card.title))).toBe(false)
    expect(cards.some((card) => card.type === 'customer' && card.title.includes('某科技公司'))).toBe(true)
  })

  it('placeholder product value must not appear in card「涉及产品」and must not widen the cross-product scenario', () => {
    // 事故形态：未解析出产品的记录 product=占位值 → 客户卡「涉及 无/不涉及」
    // 「跨 28 个产品」虚增广度（recordProductName 未过滤占位值）。
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({
          id: 'q1',
          customerName: '某集团',
          customerCode: 'C-1',
          product: '无/不涉及',
          sourceColumns: { 集团名称: '某集团', 集团客户编码: 'C-1' },
          sentiment: 'negative',
        }),
        ticket({
          id: 'q2',
          customerName: '某集团',
          customerCode: 'C-1',
          product: '模型服务平台',
          sourceColumns: { 集团名称: '某集团', 集团客户编码: 'C-1' },
          sentiment: 'negative',
        }),
      ],
    })
    const customerCard = cards.find((card) => card.type === 'customer' && card.title.includes('某集团'))
    expect(customerCard).toBeTruthy()
    expect(customerCard.intro).toContain('模型服务平台')
    expect(customerCard.intro).not.toContain('无/不涉及')
  })

  it('emits product and common cards from journey L2 in parallel with problem keys', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 'e1', product: '弹性公网IP', problemType: '无法访问', journeyL2: '退订/释放' }),
        ticket({ id: 'e2', product: '弹性公网IP', problemType: '无法访问', journeyL2: '退订/释放' }),
        ticket({ id: 'h1', product: '云主机', problemType: '控制台卡顿', journeyL2: '退订/释放' }),
        ticket({ id: 'h2', product: '云主机', problemType: '控制台卡顿', journeyL2: '退订/释放' }),
        ticket({ id: 'h3', product: '云主机', problemType: '控制台卡顿', journeyL2: '退订/释放' }),
      ],
    })
    expect(cards.some((card) => card.id === 'product:弹性公网IP:无法访问')).toBe(true)
    expect(cards.some((card) => card.id === 'product:弹性公网IP:l2:退订/释放')).toBe(true)
    expect(cards.some((card) => card.id === 'common:l2:退订/释放')).toBe(true)
  })

  it('skips unrecognized journey L2 placeholders', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 'u1', journeyL2: '未识别子环节', problemType: '' }),
        ticket({ id: 'u2', journeyL2: '未识别子环节', problemType: '' }),
        ticket({ id: 'u3', product: '云主机', journeyL2: '未识别子环节', problemType: '' }),
      ],
    })
    expect(cards.some((card) => String(card.title).includes('未识别子环节'))).toBe(false)
  })

  it('dedupes when L2 text equals the problem key title', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 'd1', problemType: '退订', journeyL2: '退订' }),
        ticket({ id: 'd2', problemType: '退订', journeyL2: '退订' }),
      ],
    })
    const titled = cards.filter((card) => card.type === 'product_issue' && card.title === '弹性公网IP · 退订')
    expect(titled).toHaveLength(1)
  })

  it('ranks recent-negative small cards above high-volume baseline-heavy customers', () => {
    const bulky = Array.from({ length: 40 }, (_, index) => ticket({
      id: `old-${index}`,
      importMonth: '2026-01',
      dataSourceType: 'post_use_rating',
      ratingScore: 8,
      problemType: '',
      customerName: '大客户甲',
      customerCode: 'BIG',
      sourceColumns: { 集团名称: '大客户甲', 集团客户编码: 'BIG' },
    }))
    bulky.push(
      ticket({
        id: 'old-recent-1',
        importMonth: '2026-08',
        dataSourceType: 'post_use_rating',
        ratingScore: 8,
        problemType: '',
        customerName: '大客户甲',
        customerCode: 'BIG',
        sourceColumns: { 集团名称: '大客户甲', 集团客户编码: 'BIG' },
      }),
      ticket({
        id: 'old-recent-2',
        importMonth: '2026-08',
        dataSourceType: 'post_use_rating',
        ratingScore: 8,
        problemType: '',
        customerName: '大客户甲',
        customerCode: 'BIG',
        sourceColumns: { 集团名称: '大客户甲', 集团客户编码: 'BIG' },
      }),
    )
    const hot = [
      ticket({ id: 'n1', product: '弹性公网IP', problemType: '退订', importMonth: '2026-06', sentiment: 'negative' }),
      ticket({ id: 'n2', product: '弹性公网IP', problemType: '退订', importMonth: '2026-07', sentiment: 'negative' }),
      ticket({ id: 'n3', product: '弹性公网IP', problemType: '退订', importMonth: '2026-08', sentiment: 'strong_negative' }),
      ticket({ id: 'n4', product: '弹性公网IP', problemType: '退订', importMonth: '2026-08', sentiment: 'negative' }),
    ]
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [...bulky, ...hot],
    })
    const customer = cards.find((card) => card.type === 'customer' && card.customerCode === 'BIG')
    const issue = cards.find((card) => card.id === 'product:弹性公网IP:退订')
    expect(customer && issue).toBeTruthy()
    expect(issue.score).toBeGreaterThan(customer.score)
  })

  it('counts neutral inquiries in density but not in recent negative', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({
          id: 'q1',
          dataSourceType: 'consultation_ticket',
          sentiment: 'neutral_inquiry',
          problemType: '配额咨询',
          importMonth: '2026-08',
        }),
        ticket({
          id: 'q2',
          dataSourceType: 'consultation_ticket',
          sentiment: 'neutral_inquiry',
          problemType: '配额咨询',
          importMonth: '2026-08',
        }),
      ],
    })
    const issue = cards.find((card) => card.id === 'product:弹性公网IP:配额咨询')
    expect(issue?.sampleSize).toBe(2)
    expect(issue?.negative).toBe(0)
    expect(issue?.score).toBeGreaterThan(0)
  })

  it('overlays unresolved from action items without dropping other scenarios', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 'a1', problemType: '退订' }),
        ticket({ id: 'a2', problemType: '退订' }),
      ],
    })
    const before = cards.find((card) => card.id === 'product:弹性公网IP:退订')
    expect(before.scenarios).not.toContain('unresolved')
    const overlaid = applyUnresolvedOverlay(cards, [
      { status: 'in_progress', content: '处理退订', productName: '弹性公网IP' },
    ])
    const after = overlaid.find((card) => card.id === 'product:弹性公网IP:退订')
    expect(after.scenarios).toContain('unresolved')
    expect(after.score).toBe(before.score + 3)
  })

  it('strips full records when compacting cards for cache', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 'a1' }),
        ticket({ id: 'a2' }),
      ],
    })
    const compact = compactRecommendCardsForCache(cards)
    expect(compact.every((card) => card.records == null)).toBe(true)
    expect(compact.some((card) => (card.recordIds || []).includes('a1'))).toBe(true)
  })

  // 12-05 Phase 0 数据卫生：生产实据——「共性问题 · 无法识别」242 条假专题
  //（problemType 占位变体漏网 SKIP_PROBLEM_KEYS）
  it('skips「无法识别」problemType placeholder variant (12-05 生产实证)', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 'u1', problemType: '无法识别' }),
        ticket({ id: 'u2', problemType: '无法识别' }),
        ticket({ id: 'u3', product: '云主机', problemType: '无法识别' }),
      ],
    })
    expect(cards.some((card) => card.title.includes('无法识别'))).toBe(false)
  })

  // 12-05 Phase 0 数据卫生：生产实据——「客户 · 客户未提供」194 条假客户专题
  //（customerName 占位值漏网 isDirtyCustomerName）
  it('skips「客户未提供」customer name placeholder (12-05 生产实证)', () => {
    const cards = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({
          id: 'c1',
          customerName: '客户未提供',
          customerCode: '',
          sourceColumns: { 集团名称: '客户未提供' },
          importMonth: '2026-08',
        }),
        ticket({
          id: 'c2',
          customerName: '客户未提供',
          customerCode: '',
          sourceColumns: { 集团名称: '客户未提供' },
          importMonth: '2026-07',
        }),
      ],
    })
    expect(cards.some((card) => card.type === 'customer' && card.title.includes('客户未提供'))).toBe(false)
  })

  // 12-05 Phase 0：worsening 基线下限——基线月均 < 1 条时倍数无意义
  //（生产实据：「基线的 221.3 倍」来自基线 0.45 条/月），不判加重
  it('worsening requires baseline monthly avg >= 1 (221 倍无意义数字消灭)', () => {
    // 近期 3 条 + 基线仅 1 条（月均 0.33）→ 不是 worsening（低基线归 emerging 承接）
    const lowBaseline = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 'w1', problemType: '时延问题' }),
        ticket({ id: 'w2', problemType: '时延问题' }),
        ticket({ id: 'w3', problemType: '时延问题', importMonth: '2026-07' }),
        ticket({ id: 'w4', problemType: '时延问题', importMonth: '2026-06' }),
      ],
    })
    const lowCard = lowBaseline.find((card) => card.title.includes('时延问题'))
    expect(lowCard.scenarios).not.toContain('worsening')
    // 基线月均 2 条 → worsening 正常判定
    const solidBaseline = recommendTopics({
      toMonth: '2026-08',
      records: [
        ticket({ id: 's1', problemType: '时延问题' }),
        ticket({ id: 's2', problemType: '时延问题' }),
        ticket({ id: 's3', problemType: '时延问题' }),
        ticket({ id: 's4', problemType: '时延问题', importMonth: '2026-05' }),
        ticket({ id: 's5', problemType: '时延问题', importMonth: '2026-05' }),
        ticket({ id: 's6', problemType: '时延问题', importMonth: '2026-05' }),
        ticket({ id: 's7', problemType: '时延问题', importMonth: '2026-06' }),
        ticket({ id: 's8', problemType: '时延问题', importMonth: '2026-06' }),
        ticket({ id: 's9', problemType: '时延问题', importMonth: '2026-06' }),
      ],
    })
    const solidCard = solidBaseline.find((card) => card.title.includes('时延问题'))
    expect(solidCard.scenarios).toContain('worsening')
  })
})

describe('buildClusterRepresentatives 全量池等比配额（12-06 重设计）', () => {
  const mkRecords = (n, prefix) => Array.from({ length: n }, (_, i) => ticket({ id: `${prefix}-${i}`, importMonth: '2026-08' }))

  it('小池保底：27 条的小主题也必有 ≥3 代表进 LLM 视野（消灭整主题遗漏）', () => {
    const big = mkRecords(200, 'big')
    const small = mkRecords(27, 'small')
    const cards = [
      { score: 10, sampleSize: 200, records: big, title: '大池·配额与权限' },
      { score: 9, sampleSize: 27, records: small, title: '小池·退订与释放' },
    ]
    const reps = buildClusterRepresentatives(cards, [...big, ...small])
    const smallCount = reps.filter((r) => r.id.startsWith('small-')).length
    expect(smallCount).toBeGreaterThanOrEqual(3)
    // 大池等比配额应显著多于小池
    const bigCount = reps.filter((r) => r.id.startsWith('big-')).length
    expect(bigCount).toBeGreaterThan(smallCount)
  })

  it('全池参与：不再 slice 前 15——低 score 小池也进召回', () => {
    const pools = Array.from({ length: 20 }, (_, i) => ({
      score: 20 - i,
      sampleSize: 10,
      records: mkRecords(10, `p${i}`),
      title: `池${i}`,
    }))
    const reps = buildClusterRepresentatives(pools, pools.flatMap((p) => p.records))
    const coveredPools = new Set(reps.map((r) => r.id.split('-')[0]))
    // 20 池全覆盖（旧实现第 16-20 池被 slice 掉）
    expect(coveredPools.size).toBe(20)
  })

  it('总量锚定：代表总数不超过 480（LLM 输入物理上限守恒）', () => {
    const pools = Array.from({ length: 30 }, (_, i) => ({
      score: 30 - i,
      sampleSize: 500,
      records: mkRecords(500, `q${i}`),
      title: `大池${i}`,
    }))
    const reps = buildClusterRepresentatives(pools, pools.flatMap((p) => p.records))
    expect(reps.length).toBeLessThanOrEqual(480)
  })
})

describe('Wave3 ② buildLlmTopicCard keywords 闸门接线', () => {
  const window = { recent: ['2026-06', '2026-07', '2026-08'], baseline: ['2026-03', '2026-04', '2026-05'] }
  // 原话全含「限速」→ 闸门过的题
  const records = [
    ticket({ id: 'rec-1', rawText: '申请 500M 带宽被限速，业务受影响' }),
    ticket({ id: 'rec-2', rawText: '带宽升级后依然被限速' }),
    ticket({ id: 'rec-3', rawText: '限速一直未解除，要求核查' }),
    ticket({ id: 'rec-4', rawText: '云主机无法开机' }),
  ]

  it('闸门通过：keywords 落卡（出双版本资格）', () => {
    const topic = { title: '带宽限速未解除', angle: '', recordIds: ['rec-1', 'rec-2', 'rec-3'], keywords: ['限速'] }
    const card = buildLlmTopicCard(topic, records, window, '近6个月', [])
    expect(card).toBeTruthy()
    expect(card.keywords).toEqual(['限速'])
  })

  it('闸门不过：keywords 清空落卡（只保样本版）——卡本身不丢', () => {
    // 「CPU」只命中 1/3 记录 → 召回 <50% → keywords 清空
    const topic = { title: '带宽限速未解除', angle: '', recordIds: ['rec-1', 'rec-2', 'rec-3'], keywords: ['CPU'] }
    const card = buildLlmTopicCard(topic, records, window, '近6个月', [])
    expect(card).toBeTruthy()
    expect(card.keywords).toEqual([])
  })

  it('keywords 缺省 → 空数组落卡（老卡形态兼容）', () => {
    const topic = { title: '带宽限速未解除', angle: '', recordIds: ['rec-1', 'rec-2', 'rec-3'] }
    const card = buildLlmTopicCard(topic, records, window, '近6个月', [])
    expect(card).toBeTruthy()
    expect(card.keywords).toEqual([])
  })
})
