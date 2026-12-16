import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import Papa from 'papaparse'

/**
 * 根因分类器黄金对拍测试（M4 · 全项目质量闸门）。
 * 全量 4097 条样例失败行回放，逐 L2 计数必须与设计文档 §6.3 黄金表 ±0。
 * 数据真源：data/API 巡检/原始数据样例（外部真实推送形态）。
 * 解析失败 5 条说明：diagnoseResult 非 JSON 文本 → 截前 800 字路径，归类含在黄金数内（M6 注释）。
 */
import { classifyPatrolRootCause, extractDiagnosticText } from './patrolRootCauseClassifier.js'
import { API_PATROL_ROOT_CAUSE_RULES_SEED } from './patrolSeeds.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SAMPLE_DIR = path.join(__dirname, '..', 'data', 'API 巡检', '原始数据样例')

/** 样例全量失败行（final_conclusion 提取后）→ L1/L2 分类 */
function loadSampleFailures() {
  // 注意：describe.skipIf 的回调仍会被 vitest 执行（用于收集用例结构），所以防御必须放在
  // 加载函数自身——仅靠 skipIf 拦不住这里的 readdirSync 抛错（12-16 无样例实测抓到）。
  if (!fs.existsSync(SAMPLE_DIR)) return []
  /** @type {Array<{text: string, error: string, isElb: boolean}>} */
  const rows = []
  const eipFiles = fs.readdirSync(path.join(SAMPLE_DIR, '明细', '弹性公网IP_虚拟私有云'))
  for (const f of eipFiles) {
    const content = fs.readFileSync(path.join(SAMPLE_DIR, '明细', '弹性公网IP_虚拟私有云', f), 'utf8')
    for (const row of Papa.parse(content, { header: true, skipEmptyLines: true }).data) {
      if (String(row.result || '').trim() === '0') {
        rows.push({ text: String(row.diagnoseResult || ''), error: '', isElb: false })
      }
    }
  }
  const elbFiles = fs.readdirSync(path.join(SAMPLE_DIR, '明细', '弹性负载均衡'))
  for (const f of elbFiles) {
    const content = fs.readFileSync(path.join(SAMPLE_DIR, '明细', '弹性负载均衡', f), 'utf8')
    for (const row of Papa.parse(content, { header: true, skipEmptyLines: true }).data) {
      if (String(row.resultStatus || '').trim() === 'FAILED') {
        rows.push({ text: String(row.diagnoseResult || ''), error: String(row.errorMessage || ''), isElb: true })
      }
    }
  }
  return rows
}

// 样例目录不入库（真实推送数据，仅本地存在）：缺失时整组跳过而非报错——CI 无样例属预期，
// 不是回归；本地有样例时照常完整运行。端到端 patrolE2E.test.js 同款处理。
const sampleAvailable = fs.existsSync(SAMPLE_DIR)

describe.skipIf(!sampleAvailable)('rootCauseClassifier 黄金对拍（设计 §6.3 ±0）', () => {
  const rules = API_PATROL_ROOT_CAUSE_RULES_SEED
  const failures = loadSampleFailures()

  it('样例失败总数 = 4097（数据源完整性自检）', () => {
    expect(failures.length).toBe(4097)
  })

  it('9.1 全量回放：逐 L2 计数对拍黄金表 ±0；待处理合计 204', () => {
    /** @type {Record<string, number>} */
    const counts = {}
    let pending = 0
    for (const f of failures) {
      const text = extractDiagnosticText(f.text, f.error, f.isElb)
      const result = classifyPatrolRootCause(text, rules)
      const key = `${result.l1}/${result.l2}`
      counts[key] = (counts[key] || 0) + 1
      if (result.productAction === '待处理') pending += 1
    }
    // 黄金表（设计 §6.3，2026-11-07 回放定稿；2026-11-18 修订：+order 0 权限/授权类——
    // 2 条双因样本（Unauthorized+配额，鉴权为直接触发因）从「配额不足/通用配额」转入权限类，配额 16→14、待处理 204→206；
    // 2026-11-26 修订：L1 拆类——规则 3/13 挪「产品可观测性不足」（日志在但读不出=产品的锅，缺省待处理），
    // 缺口两类 11+5 迁出、待处理 206→222；
    // 2026-11-30 修订：缺口类规则垫底（#424 翻案组复盘——业务语义与"未提取到错误码"描述并存时
    // 曾被规则 3/3.5 先吞误归缺口，业务规则永远轮不到；根治=缺口类（诊断能力缺口/产品可观测性不足）
    // 全部业务规则之后才评估）。旧「日志缺失/无数据」1968 条中 1826 条文本含真实业务根因描述，
    // 属旧顺序掩盖的误分类，垫底后正确改道：域名成对 +1835、锁定机制待查 +7、绑定关系 +1、
    // 缺口真语义仅剩 128；「日志无ERROR/WARN」11→9、「仅WARN结论不明」5→4（2+1 条业务文本解截胡）；
    // 待处理 222→227（+5：域名成对类本就待处理，改道只改归属不改动作）。规则 17 补 preDelete
    // 真实措辞（仍被对等连接/仍绑定——#465/466 翻案组 LLM 措辞）。
    expect(counts['参数无效&校验失败/域名与比较类型成对']).toBe(3621)
    expect(counts['诊断能力缺口/日志缺失/无数据']).toBe(128)
    expect(counts['资源锁定&并发冲突/锁定机制待查']).toBe(120)
    expect(counts['资源锁定&并发冲突/并发进行中']).toBe(96)
    expect(counts['业务冲突/绑定关系未解除']).toBe(39)
    expect(counts['资源状态异常/负载均衡器本体']).toBe(18)
    expect(counts['其他&未归类/兜底']).toBe(15)
    expect(counts['配额不足/通用配额']).toBe(14)
    expect(counts['业务冲突/HAVIP绑定业务校验']).toBe(12)
    expect(counts['产品可观测性不足/日志无ERROR/WARN']).toBe(9)    // 11-30：2 条业务语义文本垫底后改道
    expect(counts['参数无效&校验失败/IP/资源ID/地址类']).toBe(6)
    expect(counts['配额不足/HAVIP数量上限']).toBe(5)
    expect(counts['产品可观测性不足/仅WARN结论不明']).toBe(4)     // 11-30：1 条"一IP一端口"业务文本解截胡
    expect(counts['业务冲突/资源被他人占用']).toBe(4)
    expect(counts['资源状态异常/后端服务器组']).toBe(2)
    expect(counts['权限&授权不足/RAM/子账号鉴权拒绝']).toBe(2)
    expect(counts['业务冲突/DNAT规则冲突']).toBe(1)
    expect(counts['资源状态异常/监听器']).toBe(1)
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(4097)
    expect(pending).toBe(227)
  })

  it('9.2a 输入构造：ELB "null" 字符串 + errorMessage 域名成对 → 命中规则10', () => {
    const text = extractDiagnosticText('{"final_conclusion":"null"}',
      '七层转发策略PolicyDomainName与hostNameCompareType要么都为空，要么都不为空', true)
    expect(text).toContain('要么都为空')
    const r = classifyPatrolRootCause(text, rules)
    expect(r.l2).toBe('域名与比较类型成对')
  })

  it('9.2b 输入构造："null" 且无 errorMessage → 无诊断结论（L1 诊断缺口）', () => {
    const text = extractDiagnosticText('{"final_conclusion":"null"}', '', true)
    expect(text).toBe('')
    const r = classifyPatrolRootCause(text, rules)
    expect(r.l2).toBe('无诊断结论')
  })

  it('9.2c 输入构造：非 JSON 文本 → 截前 800 字参与分类', () => {
    const long = '含DNAT的超长非JSON文本' + 'x'.repeat(900)
    const text = extractDiagnosticText(long, '', false)
    expect(text.length).toBeLessThanOrEqual(800)
    expect(text).toContain('DNAT')
  })

  it('9.2d conclusion 兜底：final_conclusion 缺失时取 conclusion（合成数据，非样例）', () => {
    const text = extractDiagnosticText('{"conclusion":"存在绑定关系需先解绑"}', '', false)
    const r = classifyPatrolRootCause(text, rules)
    expect(r.l2).toBe('绑定关系未解除')
  })

  it('9.3 有序性：DNAT 文本含锁定词 → 先命中 DNAT（不归锁定）', () => {
    const r = classifyPatrolRootCause('网卡已绑定DNAT规则，且资源处于锁定状态', rules)
    expect(r.l2).toBe('DNAT规则冲突')
  })

  it('9.4 规则可配：停用规则1后 DNAT 文本落兜底', () => {
    const disabled = rules.map((r) => (r.order === 1 ? { ...r, enabled: false } : r))
    const r = classifyPatrolRootCause('已绑定DNAT规则禁止再绑定', disabled)
    expect(r.l1).toBe('其他&未归类')
  })

  it('产品侧映射挂 L2 行：规则6并发进行中=—、规则7机制待查=待处理', () => {
    const r6 = classifyPatrolRootCause('资源正在执行其他操作，处于锁定状态，并发请求被拒', rules)
    expect(r6.productAction).toBe('—')
    const r7 = classifyPatrolRootCause('目标资源被锁定处于不可操作状态', rules)
    expect(r7.productAction).toBe('待处理')
  })

  // ================== 11-17 规则表补强（真实 MCP 日志措辞，64 兜底组分析产物）

  it('11-17 资源忙/操作进行中（A桶 19 组措辞）→ 资源锁定&并发冲突', () => {
    // 「正在执行其他操作」但无「锁定」字样——规则 6/7 原关键词不覆盖
    const r1 = classifyPatrolRootCause('虚拟网卡正在执行其他操作，请稍后重试；code=CSLOPENSTACK_NETWORK_VPORT', rules)
    expect(r1.l1).toBe('资源锁定&并发冲突')
    const r2 = classifyPatrolRootCause('公网IP正在执行其他操作，请稍后重试', rules)
    expect(r2.l1).toBe('资源锁定&并发冲突')
    const r3 = classifyPatrolRootCause('网卡绑定和解绑需要一段时间，请稍后操作！', rules)
    expect(r3.l1).toBe('资源锁定&并发冲突')
  })

  it('11-17 绑定状态类（B桶 6 组措辞）→ 资源状态异常', () => {
    const r1 = classifyPatrolRootCause('该公网IP已绑定资源，不支持绑定其他资源，请检查后重新输入', rules)
    expect(r1.l1).toBe('资源状态异常')
    const r2 = classifyPatrolRootCause('port未绑定资源；code=PORT_BIND_RESOURCE_NOT_FOUND', rules)
    expect(r2.l1).toBe('资源状态异常')
  })

  it('11-17 计费/订单策略（C桶 4 组措辞）→ 业务冲突', () => {
    const r = classifyPatrolRootCause('按量或一次性订单不支持续订；code=GLOBAL_REST_BIZ_OPERATION', rules)
    expect(r.l1).toBe('业务冲突')
    const r2 = classifyPatrolRootCause('当前接口暂不支持IP与关联的共享带宽一起退订', rules)
    expect(r2.l1).toBe('业务冲突')
  })

  it('11-17 参数缺失（D桶 4 组措辞）→ 参数无效&校验失败', () => {
    const r1 = classifyPatrolRootCause('resourceId字段为必填参数，请重新输入；code=GLOBAL_REST_BIZ_PARAM_INCOMPLETE', rules)
    expect(r1.l1).toBe('参数无效&校验失败')
    const r2 = classifyPatrolRootCause('公网IP的类型不能为空；code=GLOBAL_REST_BIZ_PARAM_INCOMPLETE', rules)
    expect(r2.l1).toBe('参数无效&校验失败')
  })

  it('11-17 资源不存在（E桶措辞）→ 资源状态异常', () => {
    const r = classifyPatrolRootCause('该路由器不存在；code=CSLOPENSTACK_NETWORK_VROUTER', rules)
    expect(r.l1).toBe('资源状态异常')
  })

  it('11-17 无失败语义日志（F/G桶 25 组形态）→ extractDiagnosticText 返回空 → 诊断能力缺口', () => {
    // MCP 返回的 records 无 ERROR/WARN 行且无 errorMessage/errorCode 片段 → 提取层应判「无失败语义」返回空
    const raw = JSON.stringify({ code: '0000', msg: null, tip: '成功', data: { records: [
      { ip: '10.1.1.1', content: '[2026-11-10 16:49:38.531] [ INFO] [7] [o-18080-exec-36] [reqId-8b8a5fdc]  调用方法: execution(ReturnMessage com.chin)' },
      { ip: '10.1.1.1', content: '[2026-11-10 16:49:38.532] [ INFO] [7] [o-18080-exec-36] []  RequestIdHeaderFilter获取header中的requestId' },
    ] } })
    const text = extractDiagnosticText(raw, '', false)
    expect(text).toBe('')   // 无失败语义 → 空文本
    const r = classifyPatrolRootCause(text, rules)
    expect(r.l1).toBe('诊断能力缺口')
  })

  // ================== 11-30 修复 B：失败语义提取窗口守卫（千行日志挤占——#408/425/443 形态）

  it('11-30 失败行条数定界 N=40：千行 INFO + 15 条 WARN 全保留（#425 形态），不再 slice(0,10)', () => {
    // 真实形态（#425）：1000 条 records 里 985 条 INFO 正常链路 + 15 条 WARN（含失败语义）。
    // 旧行为：picked = slice(0,10) 只看前 10 行（INFO 淹没）→ 片段/语义丢失。
    // 新行为：失败行全量保留进分类文本（条数定界 N=40——本地库真实 max=40，当前全部组零丢失）。
    const records = []
    for (let i = 0; i < 985; i++) records.push({ content: `[2026-11-25 00:${String(i%60).padStart(2,'0')}:00] [ INFO] [7] 正常链路 filter${i}` })
    for (let i = 0; i < 15; i++) records.push({ content: `[2026-11-25 00:55:2${i}] [ WARN] [7] ReturnMessage(requestId=reqId-x${i}, state=FAILED, body=NetworkDeleteValidation` })
    const raw = JSON.stringify({ code: '0000', data: { records } })
    const text = extractDiagnosticText(raw, '', false)
    expect(text).toContain('state=FAILED')          // 失败语义可见
    expect(text).toContain('reqId-x14')              // 第 15 条 WARN 也不丢（旧行为 slice(0,10) 会丢）
  })

  it('11-30 条数定界 N=40 且无字符上限：40 条风暴全保留 + 第 41 条截 + 长报文行不因 2000 字符截断丢失语义', () => {
    // 19:30 用户拍板：N=40（真实分布 max=40 全覆盖）、去掉字符上限（实测最坏 40×3483≈139k 字，
    // 规则 includes 匹配毫秒级、落库/日报可容纳；单行长报文体是正常语义不是堆栈噪声）。
    const records = []
    for (let i = 0; i < 45; i++) records.push({ content: `[2026-11-25 00:58:${String(i).padStart(2,'0')}] [ WARN] [7] ReturnMessage(requestId=reqId-storm, attempt=${i}, state=FAILED` })
    const raw = JSON.stringify({ code: '0000', data: { records } })
    const text = extractDiagnosticText(raw, '', false)
    expect(text).toContain('attempt=39')             // 第 40 条在（N=40 全量）
    expect(text).not.toContain('attempt=40')          // 第 41 条起截（条数定界）
    // 单行长报文（3483 字 ReturnMessage body 形态）不因字符预算被截——语义完整保留
    const longBody = 'ReturnMessage(requestId=reqId-big, state=FAILED, body=PageListResp(total=8, content=[' + 'item '.repeat(600) + '], errorCode=GLOBAL_X'
    const raw2 = JSON.stringify({ code: '0000', data: { records: [{ content: `[2026-11-25 00:59:00] [ WARN] [7] ${longBody}` }] } })
    const text2 = extractDiagnosticText(raw2, '', false)
    expect(text2).toContain('code=GLOBAL_X')       // 长行尾部错误码提取为片段（frag 优先路径），不被字符截断丢失
  })

  it('11-30 无失败行但有 errorCode 片段：只取含片段的行，不拉千行 INFO 进文本', () => {
    // #379 形态变体：25 条 INFO + 行内 1 个 errorCode=GLOBAL_XXX 片段。
    // 快速路径判据只看"有无失败语义"——有片段就有失败语义，片段行进文本，INFO 海量行不进。
    const records = []
    for (let i = 0; i < 24; i++) records.push({ content: `[2026-11-23 19:55:00] [ INFO] [7] 正常链路 ${i}` })
    records.push({ content: '[2026-11-23 19:55:30] [ INFO] [7] 调用返回 errorCode=GLOBAL_REST_BIZ_ERROR, msg=参数非法' })
    const raw = JSON.stringify({ code: '0000', data: { records } })
    const text = extractDiagnosticText(raw, '', false)
    expect(text).toContain('GLOBAL_REST_BIZ_ERROR')
    expect(text).not.toContain('正常链路 23')        // 无失败语义的 INFO 行被排除
  })

  it('11-30 伪片段守卫：errorMessage=null)（ReturnMessage 闭括号形态）不得逃过 null 守卫成伪语义（#380 实锤）', () => {
    // #380 真实形态：行尾 ReturnMessage(...) 闭括号使旧正则 [^,\]]* 捕获 "null) --- [c.c.b...:98"
    // —— !=='null' 守卫被绕过，垃圾串进分类文本且 hasErrorFrag 误真（绕过快速路径初审）。
    const raw = JSON.stringify({ code: '0000', data: { records: [
      { content: '[2026-11-23 10:59:39.865] [ INFO] [7] return message : ReturnMessage(requestId=reqId-x, state=OK, body=FOREVER_DENY, errorCode=null, errorMessage=null) --- [c.c.b.n.m.config.ReturnMessageAopHandle:afterMethodReturn:98]' },
    ] } })
    const text = extractDiagnosticText(raw, '', false)
    expect(text).toBe('')   // null 值非语义——不得激活失败语义判定
  })

  it('11-30 真片段不受闭括号修复影响：errorMessage=业务描述) 仍被提取（#379 实锤形态）', () => {
    const raw = JSON.stringify({ code: '0000', data: { records: [
      { content: '[2026-11-23 19:55:26] [ INFO] [7] ReturnMessage(requestId=reqId-x, state=OK, body=FOREVER_DENY, errorCode=null, errorMessage=按量或一次性订单不支持续订)' },
    ] } })
    const text = extractDiagnosticText(raw, '', false)
    expect(text).toContain('按量或一次性订单不支持续订')
  })

  // ================== 11-30 翻案组复盘守卫（规则误命中根治——附录六实证）

  it('11-30 业务语义与缺口描述并存 → 业务规则赢，不先命中「产品可观测性不足」（#424 形态）', () => {
    // 真实首诊形态（备份库 #424）：LLM 结论如实描述"日志可见范围内校验通过、未提取到平台错误码"，
    // 同时证据里有绑定业务语义。规则 3/3.5 的否定性描述词（未提取到平台错误码/无法定位失败原因）
    // 曾先命中 → 误归「产品可观测性不足」；业务规则（绑定关系未解除）永远轮不到。
    // 根治：缺口类规则（诊断能力缺口/产品可观测性不足）垫底——只在所有业务规则不命中时才允许归入。
    const text = 'preDelete 前置校验发现网络仍被对等连接和子网绑定，存在绑定关系需先解除导致删除被拒；' +
      '日志可见范围内所有校验返回 state=OK，未提取到平台错误码'
    const r = classifyPatrolRootCause(text, rules)
    expect(r.l1).toBe('业务冲突')
    expect(r.l2).toBe('绑定关系未解除')
  })

  it('11-30 仅缺口描述、无业务语义 → 仍归「产品可观测性不足」（垫底不误伤真缺口）', () => {
    const text = '日志可见范围内所有调用正常完成，未提取到平台错误码，无法定位失败原因'
    const r = classifyPatrolRootCause(text, rules)
    expect(r.l1).toBe('产品可观测性不足')
  })

  it('11-30 纯缺口空文本 → 诊断能力缺口路径不受垫底影响', () => {
    const r = classifyPatrolRootCause('', rules)
    expect(r.l1).toBe('诊断能力缺口')
  })
})
