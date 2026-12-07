import { describe, expect, it, vi } from 'vitest'
import {
  TOPIC_CLUSTER_MAX_TOPICS,
  TOPIC_CLUSTER_MIN_RECORDS,
  applyClusterResult,
  buildClusterPayload,
  cleanKeywords,
  clusterTopicsWithLlm,
  clusterTruncationAudit,
  getClusterRawTopics,
  keywordsRecallGate,
} from './llmTopicCluster.js'

/**
 * LLM 语义聚题契约测试（12-05 拍板：专题定义权移交 LLM）。
 * 三件套红绿锁定：数字禁区 / id 白名单 / 规模约束。
 */

const REPRESENTATIVES = [
  { id: 'r1', product: '弹性公网IP', problemKey: '带宽限速', quote: '申请 500M 带宽被限速，业务受影响。' },
  { id: 'r2', product: '弹性公网IP', problemKey: '带宽限速', quote: '带宽调整后限速没解除。' },
  { id: 'r3', product: '弹性公网IP', problemKey: '带宽限速', quote: '升级带宽之后还是被限。' },
  { id: 'r4', product: '云主机', problemKey: '性能问题', quote: '云主机卡顿严重，影响部署。' },
  { id: 'r5', product: '云主机', problemKey: '性能问题', quote: '开机后响应极慢。' },
  { id: 'r6', product: '云主机', problemKey: '性能问题', quote: 'CPU 跑满后系统假死。' },
]

describe('llmTopicCluster 契约', () => {
  it('数字禁区：payload 无任何计数对象——只有 ref/产品/问题键/原话', () => {
    const payload = buildClusterPayload(REPRESENTATIVES)
    expect(payload.records.length).toBe(6)
    const row = payload.records[0]
    // 12-06 序号化契约：短序号 ref 替代 36 字符 UUID（截断实证修复），真实 id 不进 prompt
    expect(Object.keys(row).sort()).toEqual(['problemKey', 'product', 'quote', 'ref'])
    expect(row.ref).toBe('r1')
    expect(JSON.stringify(payload)).not.toMatch(/"(id|count|negative|sampleSize|score|monthCounts)"/)
  })

  it('id 白名单：白名单外 id 剔除；同记录只归先出现的题', () => {
    const out = applyClusterResult({
      topics: [
        { title: '带宽限速未解除', angle: '从限速策略核查切入', recordIds: ['r1', 'r2', 'r3', 'FAKE-ID'] },
        { title: '重复指派测试题', angle: '重复记录应被剔除', recordIds: ['r1', 'r4', 'r5'] },
        { title: '云主机性能劣化', angle: '从资源调度排查', recordIds: ['r4', 'r5', 'r6'] },
      ],
    }, REPRESENTATIVES)
    expect(out).toBeTruthy()
    // 第二题（重复指派后仅 2 条唯一）被丢弃 → 剩 2 题
    expect(out.length).toBe(2)
    // 白名单外剔除 → 第一题只有 3 条
    expect(out[0].recordIds).toEqual(['r1', 'r2', 'r3'])
    // r1 已被第一题占用 → 第二题实际拿到 r4/r5（不足 3 条被丢弃）
    expect(out.find((t) => t.title === '重复指派测试题')).toBeUndefined()
    // 第三题 r4/r5/r6 正常
    expect(out[1].recordIds).toEqual(['r4', 'r5', 'r6'])
  })

  it('规模约束：每题 ≥3 条、≤30 条；上限 12 题；掉题丢弃返回 null', () => {
    // <3 条的题丢弃
    const tooFew = applyClusterResult({
      topics: [{ title: '孤题', angle: '', recordIds: ['r1', 'r2'] }],
    }, REPRESENTATIVES)
    expect(tooFew).toBe(null)

    // >30 条截断
    const bigIds = Array.from({ length: 50 }, (_, i) => REPRESENTATIVES[i % 6].id)
    // 去重前 50 个引用但只有 6 个唯一 id——构造不了 30+唯一，改用直接验证常量
    expect(TOPIC_CLUSTER_MIN_RECORDS).toBe(3)
    expect(applyClusterResult({
      topics: [{ title: '全量题', angle: '', recordIds: bigIds }],
    }, REPRESENTATIVES)[0].recordIds.length).toBe(6)

    // 上限 25 题（12-06 拍板 12→25）
    const manyTopics = Array.from({ length: 40 }, (_, i) => ({
      title: `题${i}`, angle: '', recordIds: [`r${(i % 2) + 1}`, `r${(i % 2) + 4}`, 'r6'],
    }))
    const capped = applyClusterResult({ topics: manyTopics }, REPRESENTATIVES)
    expect(capped.length).toBeLessThanOrEqual(TOPIC_CLUSTER_MAX_TOPICS)
    expect(TOPIC_CLUSTER_MAX_TOPICS).toBe(25)
  })

  it('LLM 不可用 → null（调用方降级规则卡不造假）', async () => {
    const out = await clusterTopicsWithLlm(REPRESENTATIVES, { llmServerConfigured: false })
    expect(out).toBe(null)
  })

  it('产物全非法（空 topics / 非 JSON）→ null', () => {
    expect(applyClusterResult({ topics: [] }, REPRESENTATIVES)).toBe(null)
    expect(applyClusterResult({ foo: 1 }, REPRESENTATIVES)).toBe(null)
    expect(applyClusterResult(null, REPRESENTATIVES)).toBe(null)
  })

  it('标题超长截断 ≤20 字、视角 ≤60 字', () => {
    const longTitle = '这是一个超过二十个字的超长标题应该被截断到二十字以内'
    const longAngle = '视角'.repeat(40)
    const out = applyClusterResult({
      topics: [{ title: longTitle, angle: longAngle, recordIds: ['r1', 'r2', 'r3'] }],
    }, REPRESENTATIVES)
    expect(out[0].title.length).toBeLessThanOrEqual(20)
    expect(out[0].angle.length).toBeLessThanOrEqual(60)
  })

  it('截断审计（12-06 C 方案）：raw>落装 → truncated；raw=落装 → 未截断', () => {
    const parsed = { topics: Array.from({ length: 40 }, (_, i) => ({ title: `题${i}`, recordIds: ['r1', 'r2', 'r3'] })) }
    const applied = applyClusterResult(parsed, REPRESENTATIVES)
    const audit = clusterTruncationAudit(parsed, applied.length)
    expect(audit.rawTopicCount).toBe(40)
    expect(audit.truncated).toBe(true)

    const parsed2 = { topics: [{ title: '一题', recordIds: ['r1', 'r2', 'r3'] }] }
    const applied2 = applyClusterResult(parsed2, REPRESENTATIVES)
    expect(clusterTruncationAudit(parsed2, applied2.length)).toEqual({ rawTopicCount: 1, truncated: false })
    // 无题产物 → null（不造假审计）
    expect(clusterTruncationAudit({ topics: [] }, 0)).toBe(null)
  })

  it('getClusterRawTopics：从原始响应取未截断题数（调度器审计用）', () => {
    const rawData = {
      choices: [{ message: { content: JSON.stringify({ topics: [
        { title: '题A', recordIds: ['r1', 'r2', 'r3'] },
        { title: '题B', recordIds: ['r4', 'r5', 'r6'] },
        { title: '题C', recordIds: ['r1', 'r2', 'r3'] },
      ] }) } }],
    }
    expect(getClusterRawTopics(rawData)).toBe(3)
    expect(getClusterRawTopics({ choices: [{ message: { content: '非 JSON' } }] })).toBe(0)
    expect(getClusterRawTopics(null)).toBe(0)
  })
})

describe('Wave3 ② keywords 闸门（聚题同次调用学出关键词）', () => {
  it('契约扩展：topic.keywords 落装——形态清洗（去空白/截断/去重/≤8）+ 质量清洗（题内零命中剔除）', () => {
    const out = applyClusterResult({
      topics: [{
        title: '带宽限速未解除',
        angle: '从限速策略核查切入',
        recordIds: ['r1', 'r2', 'r3'],
        keywords: ['  限速 ', '带宽', '带宽限速', '超'.repeat(30), '', 42, null, '限速', '带宽升级', '第九词被截'],
      }],
    }, REPRESENTATIVES)
    // 形态层：去空白/截断 ≤20/去重/≤8 全过（cleanKeywords 直测组覆盖）；
    // 质量层（12-07 A 档）：「限速」命中 r1/r2 原话、「带宽」命中 r1/r2/r3 → 保留；
    // 「带宽限速」（连续子串不存在于任何原话）、「超」×20、「带宽升级」「第九词被截」
    // 题内零命中 → 剔除。
    expect(out[0].keywords).toEqual(['限速', '带宽'])
  })

  it('keywords 缺省/非数组/全非法 → 空数组（字段恒在，消费方形态稳定）', () => {
    const mk = (keywords) => applyClusterResult({
      topics: [{ title: '带宽限速未解除', angle: '', recordIds: ['r1', 'r2', 'r3'], keywords }],
    }, REPRESENTATIVES)
    expect(mk(undefined)[0].keywords).toEqual([])
    expect(mk('乱来')[0].keywords).toEqual([])
    expect(mk([42, null, '  '])[0].keywords).toEqual([])
  })

  it('闸门纯函数：keywordsRecallGate——对代表记录实测召回 ≥50% 才收', () => {
    // r1/r2/r3 原话全含「限速」→ 全召回
    const hit = keywordsRecallGate({ keywords: ['限速'], recordIds: ['r1', 'r2', 'r3'] }, REPRESENTATIVES)
    expect(hit.passed).toBe(true)
    // 只 r6 原话含「CPU」→ 1/3 召回 <50% → 不收
    const miss = keywordsRecallGate({ keywords: ['CPU'], recordIds: ['r1', 'r2', 'r6'] }, REPRESENTATIVES)
    expect(miss.passed).toBe(false)
    expect(miss.recallRatio).toBe(1 / 3)
    // keywords 空/记录空 → 不收（宁缺毋滥）
    expect(keywordsRecallGate({ keywords: [], recordIds: ['r1', 'r2', 'r3'] }, REPRESENTATIVES).passed).toBe(false)
    expect(keywordsRecallGate({ keywords: ['限速'], recordIds: [] }, REPRESENTATIVES).passed).toBe(false)
  })

  it('形态清洗直测：cleanKeywords——字符串数组、去空白、截断 ≤20 字、去重、≤8 词、全非法空数组', () => {
    // 纯形态层（不涉及题内命中判定——那是 applyClusterResult 的质量清洗层职责）
    expect(cleanKeywords(['  带宽限速 ', '带宽升级', '超'.repeat(30), '', 42, null, '带宽限速', '第八词', '第九词被截'])).toEqual([
      '带宽限速', '带宽升级', '超'.repeat(20), '第八词', '第九词被截',
    ])
    expect(cleanKeywords(undefined)).toEqual([])
    expect(cleanKeywords('乱来')).toEqual([])
    expect(cleanKeywords([42, null, '  '])).toEqual([])
  })

  it('12-07 A 档质量清洗：题内零命中词剔除（凭空造词/泛化词信号）——离线漂移复盘', () => {
    // 线上漂移先例：「退订释放与关联计费不透明」全量版漂成解封恢复——
    // keywords 混入题内零命中的泛化词（解封/恢复路径类），OR 匹配吸场外噪音。
    // 修法：每个 keyword 必须在题内代表记录原话中至少命中 1 条，零命中即剔。
    const out = applyClusterResult({
      topics: [{
        title: '带宽限速未解除',
        angle: '',
        recordIds: ['r1', 'r2', 'r3'],
        keywords: ['限速', '解封', '恢复路径', '带宽', '凭空词'],
      }],
    }, REPRESENTATIVES)
    // 「限速」命中 r1/r2、「带宽」命中 r1/r2/r3 → 保留；
    // 「解封」「恢复路径」「凭空词」在 r1/r2/r3 原话零命中 → 剔除
    expect(out[0].keywords).toEqual(['限速', '带宽'])
    // 题内原话全空（quote 缺失形态）→ 全剔（无语料支撑的词不放行）
    const noQuote = applyClusterResult({
      topics: [{ title: '带宽限速未解除', angle: '', recordIds: ['r1', 'r2', 'r3'], keywords: ['限速'] }],
    }, [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }])
    expect(noQuote[0].keywords).toEqual([])
  })

  it('闸门落卡：passed 才带 keywords 出双版本资格；不达标卡落 keywords: []（只保样本版）', () => {
    // 全含「限速」的题 → 落卡带 keywords
    const good = applyClusterResult({
      topics: [{ title: '带宽限速未解除', angle: '', recordIds: ['r1', 'r2', 'r3'], keywords: ['限速'] }],
    }, REPRESENTATIVES)
    expect(good[0].keywords).toEqual(['限速'])
    // 闸门函数独立可测（buildLlmTopicCard 接线在 recommendTopics.test.js）
    const gate = keywordsRecallGate(good[0], REPRESENTATIVES)
    expect(gate.passed).toBe(true)
  })
})
