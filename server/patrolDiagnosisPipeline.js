/**
 * API 巡检诊断编排管线（11-18 拍板：归类流程倒转——LLM 先产结论文本，归因规则表后定大类）。
 *
 * 旧流程（11-17）：规则引擎先初筛（命中=加速路径省 LLM）→ 未命中才 LLM——
 *   规则命中组 conclusion 落日志原文、evidence/direct_cause 全空（UI 明显质量断崖）。
 * 新流程（本模块，11-18 用户拍板「根因归类应基于 LLM 后的结论文本对照归因规则」）：
 *   ① 快速路径：无失败语义日志（extractDiagnosticText 空产出）→ 直接判「诊断能力缺口」，
 *      不烧 LLM 调用（正常调用日志是无信息输入，LLM 只会编造）。
 *   ② LLM 结构化分析：全部组都跑（五段：conclusion/directCause/evidence/suggestion）。
 *   ③ 归因规则表对「LLM 产物文本」匹配（结论+直接原因+证据拼接——directCause 是原文日志行
 *      摘录，规则表日志关键词（IS_LOCKING/正在执行等）仍可命中，保持规则表兼容面）——
 *      命中 → 规则 L1/L2 定类（规则表=归类真源，运营在 UI 维护）。
 *   ④ 未命中 → LLM 枚举判断兜底定 L1（l2=LLM结构化诊断，strictLabels 只选不造）。
 *   ⑤ 降级：LLM 未配置（合法状态）/未产出 → 旧链路（规则对日志原文），结论=原文，源=rule。
 *
 * root_cause_source 值域不变（llm/rule/null）：llm=五段为 LLM 结构化产物（含规则定类组——
 * 类是规则定的，五段是 LLM 产的，标注只描述五段产出方）；rule=降级链路产物。
 *
 * 失败语义（11-17 拍板沿袭）：llmFailed=true（3 次重试全败）→ 调用方视为「未诊断」——
 * 保持组 pending、不落库、不推垃圾分类（明日跑批自然重试）。
 */
import { analyzeFailureByLlm } from './patrolDiagnosisLlmAnalyzer.js'
import { classifyPatrolRootCause, extractDiagnosticText } from './patrolRootCauseClassifier.js'
import { isExemptFromProductAction } from './patrolActionExemptions.js'

/**
 * LLM 产物文本 → 规则表分类输入（11-18 拍板口径：基于 LLM 结论文本对照规则）。
 * 只取结论（LLM 语义产物）；结论空时退证据句（同为 LLM 清洗语义）。
 * 【排除 directCause——真实链路实证（#288）】：directCause 是原始日志行摘录，
 * 同一请求的日志常含其他校验阶段的关键词（如 RAM 鉴权失败组的日志行里混着
 * 「IPv4地址不存在」），拼进分类文本会让规则表被日志噪声劫持、归错大类
 * （实测：结论明说 RAM 鉴权拒绝，规则却判「参数无效&校验失败」）。
 * @param {{ conclusion: string | null, evidence: string[] }} llmReport
 * @returns {string}
 */
function buildClassificationText(llmReport) {
  const conclusion = String(llmReport.conclusion || '').trim()
  if (conclusion) return conclusion
  return (Array.isArray(llmReport.evidence) ? llmReport.evidence : []).filter(Boolean).join('；')
}

/**
 * 诊断编排管线主函数（MCP 日志原文 → { 分类, 五段, 来源, 失败语义 }）。
 *
 * @param {string} mcpText fetchPatrolDiagnosticLogs 合成响应原文（全量日志 JSON）
 * @param {{ apiPath?: string, poolName?: string, userName?: string, productKey?: string, isElb?: boolean }} groupCtx 组上下文（isElb 影响 extractDiagnosticText 拼 errorMessage 语义）
 * @param {{ rules: import('./patrolSeeds.js').PatrolRootCauseRule[], llm?: { apiKey?: string, baseUrl?: string, model?: string, forward?: typeof import('./llmProxy.js').forwardLlmChatCompletion }, onStage?: (stage: string, msg: string) => void }} deps
 *   rules 必传（归因规则表——真源 meta.taxonomy_managed 种子/运营维护）；
 *   llm 可注入测试替身；onStage 可选进度回调（脚本端日志用）。
 * @returns {Promise<{
 *   status: 'success' | 'no_diagnosis',
 *   l1: string, l2: string, productAction: '待处理' | '—',
 *   rootCauseSource: 'llm' | 'rule' | null,
 *   conclusion: string | null, directCause: string[], evidence: string[], suggestion: string | null,
 *   actionReason: string | null,
 *   llmAttempts: number, llmFailed: boolean,
 * }>}
 *   status='no_diagnosis' = LLM 3 次全败（调用方保持组 pending，不落库不推分类）；
 *   status='success' 但 rootCauseSource='rule' = LLM 未配置/未产出的降级链路（合法状态）。
 */
export async function runPatrolDiagnosisPipeline(mcpText, groupCtx = {}, deps = {}) {
  const outcome = await runPatrolDiagnosisPipelineInner(mcpText, groupCtx, deps)
  // 11-21 10:38 拍板：豁免白名单精确匹配（客户名×接口路径双全等）替代 11-20 全量仿真豁免
  // （面太大——真实客户账号名意外含 test 会被静默豁免）。统一出口豁免覆盖全部成功分支；
  // 三消费方共享：部署端 + plan-c 两脚本。管线层硬规则（数据层一致），非消费层过滤。
  if (outcome.status === 'success' && outcome.productAction === '待处理'
      && isExemptFromProductAction(groupCtx.userName, groupCtx.apiPath, groupCtx.poolName)) {
    outcome.productAction = '—'
    const reason = '命中处理豁免白名单（客户×接口精确组合），不占用产品侧处理'
    outcome.actionReason = outcome.actionReason ? `${outcome.actionReason}；${reason}` : reason
  }
  return outcome
}

/**
 * 管线主体（原 runPatrolDiagnosisPipeline 实现——豁免包装的内层，勿直接调用）。
 * @param {string} mcpText
 * @param {{ apiPath?: string, poolName?: string, userName?: string, productKey?: string, isElb?: boolean }} groupCtx
 * @param {{ rules: import('./patrolSeeds.js').PatrolRootCauseRule[], llm?: { apiKey?: string, baseUrl?: string, model?: string, forward?: typeof import('./llmProxy.js').forwardLlmChatCompletion }, onStage?: (stage: string, msg: string) => void }} deps
 */
async function runPatrolDiagnosisPipelineInner(mcpText, groupCtx = {}, deps = {}) {
  const { rules } = deps
  const onStage = typeof deps.onStage === 'function' ? deps.onStage : null
  const isElb = Boolean(groupCtx.isElb)
  const text = extractDiagnosticText(mcpText, '', isElb)

  // ---------- ① 快速路径初审 + ② LLM 复核（11-30 19:48 用户拍板：快速路径降为初审）。
  // 旧设计「判空即终审不烧 LLM」的动机（正常日志喂 LLM 只会编造）被实测推翻：
  // #379 实证——快速路径视野判空的组，LLM 选行器（extractLogLinesForLlm 的语义行层：
  // 含「失败/异常/告警/ErrorCode」等词的无级别行）能读到真实业务拒绝语义
  // （errorMessage=按量或一次性订单不支持续订）——快速路径盲区是真实误判源（#424 型）。
  // 复核语义：L1 归 LLM 复核产物（LLM 读出业务根因=翻案，读不出=确认缺口）；
  // 维持缺口时「可观测性不足 vs 诊断能力缺口」的分支仍按 hasRecords 确定性判据
  // （日志在不在是检索事实，不归 LLM 管）。复核全败 → 初审形态判定兜底（明日可重试语义保留）。
  if (!text.trim()) {
    let hasRecords = false
    try {
      const parsed = JSON.parse(String(mcpText || '{}'))
      const recs = parsed?.data?.records
      hasRecords = Array.isArray(recs) && recs.length > 0
    } catch { /* 非 JSON 原文形态——保守按缺口（无法证明日志在） */ }
    // 初审类目（复核失败/未配置 LLM 时的兜底，也是复核确认时的语义分支判据）
    const initialL1 = hasRecords ? '产品可观测性不足' : '诊断能力缺口'
    const initialL2 = hasRecords ? '失败原因未落日志' : ''
    const initialAction = hasRecords ? '待处理' : '—'

    // records 空无可复核（LLM 无输入，不烧调用）——直接终审诊断能力缺口
    if (!hasRecords) {
      onStage?.('diagnose', '无失败语义·日志缺数据（快速路径）→「诊断能力缺口」')
      return {
        status: 'success',
        l1: initialL1,
        l2: initialL2,
        productAction: initialAction,
        rootCauseSource: null, // 无 LLM 产物、无规则对语义的匹配——旧形态数据该列为 null（11-17 前）
        conclusion: null,
        directCause: [],
        evidence: [],
        suggestion: null,
        llmAttempts: 0,
        llmFailed: false,
      }
    }
    // 日志在 → LLM 复核（语义行视野是复核的价值所在——快速路径读不出的它可能读得出）
    onStage?.('diagnose', '无失败语义（快速路径初审）→ LLM 复核')
    const review = await analyzeFailureByLlm(mcpText, {
      apiPath: groupCtx.apiPath, poolName: groupCtx.poolName, userName: groupCtx.userName, productKey: groupCtx.productKey,
    }, {
      onRetry: (attempt, reason) => onStage?.('diagnose', `复核 LLM 第 ${attempt} 次失败（${reason}）——重试`),
      llm: deps.llm,
    })
    // 复核全败（或未配置 LLM）→ 初审形态判定兜底：归缺口候选、五段空、源=null
    // （失败不落库调用方保持 pending；未配置=合法降级，缺口判定本就基于检索事实）
    if (review.llmFailed || !review.byLlm) {
      onStage?.('diagnose', review.llmFailed
        ? `复核 LLM ${review.attempts} 次全败——初审兜底「${initialL1}」`
        : '复核 LLM 未配置/未产出——初审兜底')
      return {
        status: 'success',
        l1: initialL1,
        l2: initialL2,
        productAction: initialAction,
        rootCauseSource: null,
        conclusion: null, directCause: [], evidence: [], suggestion: null,
        actionReason: null,
        llmAttempts: review.llmFailed ? review.attempts : 0,
        llmFailed: false,
      }
    }
    // 复核产出 → 按复核产物归类（与主路径同构：规则对复核结论文本定类 → 未命中枚举兜底）
    const classificationText = buildClassificationText(review)
    const classified = classifyPatrolRootCause(classificationText, rules)
    if (classified.l1 !== '其他&未归类' && classified.l1 !== '诊断能力缺口') {
      onStage?.('diagnose', `复核规则命中 →「${classified.l1}」`)
      return {
        status: 'success',
        l1: classified.l1,
        l2: classified.l2,
        productAction: review.needsProductAction === false ? '—' : '待处理',
        rootCauseSource: 'llm',
        conclusion: review.conclusion,
        directCause: review.directCause,
        evidence: review.evidence,
        suggestion: review.suggestion,
        actionReason: review.actionReason ?? null,
        llmAttempts: review.attempts,
        llmFailed: false,
      }
    }
    // 复核未命中规则 → 枚举兜底；LLM 若判缺口类则回落初审分支（日志在=可观测性不足语义锁定）
    const reviewL1 = review.rootCauseL1 && review.rootCauseL1 !== '诊断能力缺口' && review.rootCauseL1 !== '其他&未归类'
      ? review.rootCauseL1
      : initialL1
    const isConfirmGap = reviewL1 === initialL1
    onStage?.('diagnose', isConfirmGap
      ? `复核确认读不出失败语义 → 维持「${initialL1}」`
      : `复核枚举兜底 →「${reviewL1}」`)
    return {
      status: 'success',
      l1: reviewL1,
      l2: isConfirmGap ? initialL2 : (review.rootCauseL2 || extractL2FromConclusion(review.conclusion)),
      productAction: isConfirmGap ? initialAction : (review.needsProductAction === false ? '—' : '待处理'),
      rootCauseSource: 'llm',
      conclusion: review.conclusion,
      directCause: review.directCause,
      evidence: review.evidence,
      suggestion: review.suggestion,
      actionReason: review.actionReason ?? null,
      llmAttempts: review.attempts,
      llmFailed: false,
    }
  }

  // ---------- ② LLM 结构化分析（全部组——11-18 拍板：归类输入=LLM 结论文本）
  const analysis = await analyzeFailureByLlm(mcpText, {
    apiPath: groupCtx.apiPath, poolName: groupCtx.poolName, userName: groupCtx.userName, productKey: groupCtx.productKey,
  }, {
    onRetry: (attempt, reason) => onStage?.('diagnose', `LLM 第 ${attempt} 次失败（${reason}）——重试`),
    // analyzer 契约是 deps.llm.forward（嵌套）——spread 平铺会被无视并静默回退真配置，
    // 必须嵌套传递（红绿实测教训：平铺时 mock 丢失、真网关被调）。
    llm: deps.llm,
  })

  // ---------- 失败语义：3 次全败 → 未诊断（调用方保持 pending）
  if (analysis.llmFailed) {
    onStage?.('diagnose', `LLM ${analysis.attempts} 次全失败——视为未诊断（保持 pending，明日重试）`)
    return {
      status: 'no_diagnosis',
      l1: '其他&未归类', l2: '', // 11-18 拍板：L2 是场景不是来源标注——未诊断无场景，置空
      productAction: '待处理',
      rootCauseSource: null,
      conclusion: null, directCause: [], evidence: [], suggestion: null,
      actionReason: null,
      llmAttempts: analysis.attempts, llmFailed: true,
    }
  }

  // ---------- ⑤ 降级：LLM 未配置（合法状态）/未产出 → 旧链路（规则对日志原文）
  if (!analysis.byLlm) {
    const classified = classifyPatrolRootCause(text, rules)
    onStage?.('diagnose', `LLM 未产出（未配置/空产出）——降级规则链路 →「${classified.l1}」`)
    return {
      status: 'success',
      l1: classified.l1,
      l2: classified.l2,
      productAction: classified.productAction,
      rootCauseSource: 'rule',
      conclusion: text || null, // 降级链路结论=日志原文（既有语义——LLM 未配置环境的合法形态）
      directCause: [],
      evidence: [],
      suggestion: null, // 调用方走建议生成器兜底（generateDiagnosisSuggestion(text, text, l1)）
      llmAttempts: analysis.attempts,
      llmFailed: false,
    }
  }

  // ---------- ③④ LLM 已产出：规则表对 LLM 产物文本定类；未命中 → LLM 枚举兜底
  const classificationText = buildClassificationText(analysis)
  const classified = classifyPatrolRootCause(classificationText, rules)
  // 11-26 拆类注：白名单原排除「诊断能力缺口」（走枚举兜底）——规则 3/3.5/13 已挪新 L1
  // 「产品可观测性不足」（精确语义规则，命中即采），只有规则表兜底类不采信走枚举。
  if (classified.l1 !== '其他&未归类' && classified.l1 !== '诊断能力缺口') {
    // 规则命中（对 LLM 语义文本）——规则表=归类真源
    onStage?.('diagnose', `规则命中（LLM 语义文本）→「${classified.l1}」`)
    // 11-24 拍板：productAction 统一 LLM 现场判定优先（needsProductAction）——消除双路径矛盾
    // （#377 枚举路径判「—」vs #378 规则路径硬编码「待处理」，业务实质同为规则限制结论却相反）。
    // analyzer 对缺失字段保守归一 true（analyzer.js:230），LLM 产物恒有判定——与枚举分支
    // （:174）同语义；规则表 productAction 仅在 LLM 未产出（降级链路 byLlm=false 分支）时生效。
    // 两值不一致时 actionReason 如实标注，供抽屉人工复核。
    const llmAction = analysis.needsProductAction === false ? '—' : '待处理'
    const productAction = analysis.byLlm ? llmAction : classified.productAction
    let actionReason = analysis.byLlm ? analysis.actionReason ?? null : null
    if (analysis.byLlm && llmAction !== classified.productAction) {
      const note = `规则表倾向 ${classified.productAction}，LLM 现场判 ${llmAction}`
      actionReason = actionReason ? `${actionReason}；${note}` : note
    }
    return {
      status: 'success',
      l1: classified.l1,
      l2: classified.l2,
      productAction,
      rootCauseSource: 'llm', // 五段是 LLM 产的（类是规则定的——标注只描述五段产出方）
      conclusion: analysis.conclusion,
      directCause: analysis.directCause,
      evidence: analysis.evidence,
      suggestion: analysis.suggestion,
      actionReason,
      llmAttempts: analysis.attempts,
      llmFailed: false,
    }
  }
  // 规则未命中 → LLM 枚举判断（analyzeFailureByLlm 已产 rootCauseL1——同一调用产物直接用，不二次调用）
  const l1 = analysis.rootCauseL1 || '其他&未归类'
  onStage?.('diagnose', `规则未命中——LLM 枚举判断 →「${l1}」`)
  // 11-18 拍板：productAction 由 LLM 现场判定（needsProductAction）——客户侧使用问题/瞬时冲突=—，
  // 产品缺陷/平台故障=待处理；保守默认 true。L2 优先 LLM 生成场景，缺失时从结论提取兜底。
  const productAction = analysis.needsProductAction === false ? '—' : '待处理'
  return {
    status: 'success',
    l1,
    l2: analysis.rootCauseL2 || extractL2FromConclusion(analysis.conclusion), // L2=细分场景：LLM 生成优先、结论首句兜底
    productAction,
    rootCauseSource: 'llm',
    conclusion: analysis.conclusion,
    directCause: analysis.directCause,
    evidence: analysis.evidence,
    suggestion: analysis.suggestion,
    actionReason: analysis.actionReason, // 判定理由——供抽屉展示给人工复核
    llmAttempts: analysis.attempts,
    llmFailed: false,
  }
}

/**
 * L2 细分场景提取（11-18 拍板：L2 是场景不是来源标注）——从 LLM 结论取首句核心语义短语。
 * 规则：取第一句；剥「根因/原因/导致/因为」等引导词与句末标点；≤24 字；空结论 → '语义识别待细分'。
 * @param {string | null} conclusion LLM 诊断结论
 * @returns {string}
 */
function extractL2FromConclusion(conclusion) {
  const first = String(conclusion || '')
    .split(/[。；;.！!？?\n]/)[0] // 首句
    .trim()
  if (!first) return '语义识别待细分'
  const cleaned = first
    .replace(/^(根因|原因|直接原因|故障原因|失败原因|经分析|诊断结果)[是为：:\s]*/i, '')
    .replace(/[，,]\s*(由于|因为|系)\s*/g, '，')
    .trim()
  return cleaned.length > 24 ? `${cleaned.slice(0, 24)}…` : cleaned
}
