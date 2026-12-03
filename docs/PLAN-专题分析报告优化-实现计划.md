# 专题分析报告优化 · 实现计划

> 2026-12-03 · 基于方案讨论（四痛点：统计堆砌无洞察 / 信息层级弱 / 看完不知道做什么 / 报告价值低）拆解。
> 方案要点：金字塔三层信息架构（L1 决策层 / L2 洞察层 / L3 证据层）+ 生成管线五阶段（规则出事实、LLM 出判断）。
> 顺序拍板：**先渲染层重构**——消费端先定型，生产端再供给，避免先做数据后改展示的返工。

---

## 总览

| 阶段 | 名称 | 目标 | 关键产物 | 依赖 |
|---|---|---|---|---|
| P1 | 渲染层金字塔重构 | 纯前端重排：现有数据即可交付，痛点②直接消掉 | `TopicBriefView.jsx` 重构 + 真渲染测试 | 无 |
| P2 | 规则事实层增强 | 「哪里不一样」章补真对比数据（纯规则算） | `signalPack.comparisons` | P1（占位消费点） |
| P3 | LLM 判断层 | 一句话结论 / 假说排序 / 叙事 / 建议具体化，痛点①③④核心解法 | `llmInsight.js` + `analysis.insight` | P1（占位）、P2（对比信号作输入） |
| P4 | 行动化与收尾 | 建议卡消费 LLM 产物 + 导出/文档/存量对齐 | markdown 对齐、DESIGN 文档更新 | P2、P3 |

**边界（全程不做）**：不动推荐选题规则（recommendTopics）、不动 meta 存储结构与报告条数上限、不新增路由（埋点映射已覆盖 `/topics`）、不动 `ensureTopicAnalysis` 现场拼装机制（旧报告兼容靠它）、P1/P2 零 LLM 改动。

---

## P1：渲染层金字塔重构（纯前端，数据契约零改动）

### P1-0 设计原则

1. **只用现有 brief 字段**：L1/L2/L3 全部内容均能从现有 `decision` / `analysis` / `scope` / `sources` 字段渲染。Phase 2/3 的新字段（`comparisons`、`insight`）按**可选消费**：拿不到则整块不渲染（不渲染空占位框，空框让用户困惑）。
2. **去重**：同一信息在页内只出现一次。现状三层重复（主导切面条 → otherFacets 行 → Collapse 明细）收编为「L2 摘要一句 + L3 明细」两处，且 L3 默认折叠。
3. **旧报告兼容**：无 `analysis` 的报告经 `ensureTopicAnalysis` 现场拼装后与新报告同构渲染（现状机制，保持）。

### P1-1 字段映射（金字塔三层 ← 现有数据）

| 层 | 区块 | 数据源（现有字段） | 默认展开 |
|---|---|---|---|
| L1 决策层 | P0/P1/P2 色块 + 信号 | `decision.urgency` | 全展开 |
| L1 | 一句话判断 + 置信度 | `decision.qualitative.text/confidence` | 全展开 |
| L1 | 主行动四格（做什么/谁来做/多急/怎么验证） | `decision.action` | 全展开 |
| L1 | 趋势对比条（近期 vs 基线月均）+ 月度迷你柱 | `metrics.recentAvg/baselineAvg/monthCounts` | 全展开 |
| L2 洞察层 | 发生了什么：事实列表 + 原话簇 | `analysis.qualitative.facts/quoteGroups` | 首章展开 |
| L2 | 为什么发生：机制链条 + 竞争假说 | `analysis.whyHappened.chain/hypotheses` | 折叠 |
| L2 | 哪里不一样（**P2 前不渲染**） | `analysis.comparisons`（P2 新增） | 折叠 |
| L2 | 建议：动作+角色+验收口径+证据链 | `analysis.recommendations` | 折叠 |
| L3 证据层 | 7 维明细 + 交叉核对表 | `analysis.quantitative.structures` / `whyHappened.crossTabs` | 全折叠 |
| L3 | 全部原话 / 拜访 / 举措 / 口径缺口 / 信息源表 | `analysis.qualitative`、`brief.visits/actions/toSupplement/sources` | 全折叠 |
| L3 | 数据口径与匹配方式 | `scope.matchNote`、`whyNow` | 全折叠 |

### P1-2 改动点

**`src/components/topicAnalysis/TopicBriefView.jsx`（重构主体）**

- 结构改为三段 `<section>`（L1/L2/L3），`CHAPTERS` 导航数组改为三层分组标注（决策 / 洞察·四子章 / 证据）。
- L1：现结论板四格保留但压缩高度；新增趋势对比条（近期/基线两段横条 + 倍率文案，复用 `dominantStructure` 的条形样式先例）；「为什么是现在」= `urgency.signals` 改为 L1 信号行。
- L2：每章套 `Chapter` 组件（保留），但折叠策略改为「首章展开、其余 Collapse」；原话簇标题行保留锚点跳转；`EvidenceLinks` 改造为「依据 N 条」点击后**展开 L3 并滚动锚定到对应行**（现在只展开工单号按钮组，改为先开 L3 折叠面板再锚定）。
- L3：把现状散落的 4 个 Collapse（各维度明细 / 旁证与缺口 / 交叉核对 / 依据与口径）合并为单个「证据层」区，一个总开关 + 内部小节；7 维 `ShareBars` 保留原实现移入。
- **顺手清历史存量**（UI 规范 §6 表中登记项）：`Chapter` 组件的 `Typography.Title level={5}` → `page-card-header` + `page-card-title`（14px/600）。
- 保持：`page-sticky-chrome` TOC 导航（页面级用法，现状正确，无卡片内嵌问题）、`IntersectionObserver` activeId 机制、`quote-list` 类名、`ensureTopicAnalysis` 调用。

**`src/components/topicAnalysis/TopicBriefView.layout.test.js`（重写，属预期重写非守卫报警）**

- marker 顺序断言更新为金字塔顺序：`conclusion → 趋势对比 → qualitative → why-happened → recommendations → appendix`，新增 L1/L2/L3 分层标记断言。
- 保留既有防回归断言：`page-sticky-chrome`、`quote-list`、`ensureTopicAnalysis`、`用户原话` 唯一性、不含 `InsightCard`。

**新增 `src/components/topicAnalysis/TopicBriefView.render.test.jsx`（真渲染，node 环境）**

- 对齐 `PostUseJiraTab.chrome.render.test.jsx` 先例，`renderToStaticMarkup` 断言：
  - L3 默认折叠态：SSR 下 Collapse 不渲染 children → 维度明细/信息源表不在初始 HTML；
  - 降级态：无 `analysis.comparisons` 的 brief →「哪里不一样」区块整块不出现在 HTML；无 `decision` 的旧 brief → 提示重算文案（现状行为保持）;
  - L1 完整性：P 级色块、四格、趋势条在初始 HTML。

**同步更新**

- `docs/conventions/页面UI规范.md` §6 存量表：TopicBriefView 的 `Title level={5}` 行标记已清。

### P1-3 验收

- vitest 子集：`npx vitest run src/lib/topicAnalysis/ src/components/topicAnalysis/`（非沙箱 + `env -u NODE_OPTIONS`）。
- typecheck 触碰文件零新增。
- UI 结构改动按纪律**真机目检**并在交付说明显式声明：三档数据各看一遍——新报告（有 analysis）、旧报告（现场拼装）、无 decision 报告（重算提示）。

---

## P2：规则事实层增强（对比信号，纯规则算）

### P2-1 目标

「哪里不一样」章要有真对比，不再是无参照系的堆砌。对比基线不需要新输入——**matched 之外的记录就在 `collectTopicEvidence` 手边**。

### P2-2 改动点

**`src/lib/topicAnalysis/collectEvidence.js`**

- `buildSignalPack` 新增 `comparisons` 块（生成端算好存入 signalPack，随 brief 持久化）：
  - `productBaseline`：同产品、非本专题匹配的记录 → 近期/基线月均、负向率、问题类型集中度（P0 口径：`records` 数组中 product 相同但 `recordMatchesTopic` 为 false 的子集，量级小则标 `sparse: true`）；
  - `monthOverMonth`：近 3 个月逐月环比（`monthCounts` 已有，纯派生）；
  - `customerMix`：客户等级构成（金牌/银牌占比，`customerTier` 已有字段）;
  - `sourceResonance`：跨来源共振明细（投诉/咨询/用后即评分摊，`countsBySource` 已有，补负向口径拆分）。
- **旧报告边界**：`signalPack` 已持久化但无 `comparisons` → `ensureTopicAnalysis` 现场拼不出 → 「哪里不一样」继续不渲染；用户「按系统数据重算」后出现。此行为写进 DESIGN 文档。

**`src/lib/topicAnalysis/buildTopicAnalysisChapters.js`**

- 新增 `buildComparisons(brief, pack)`：消费 `comparisons` 生成 `analysis.comparisons`，形态：

```js
{
  headline: '该问题近期月均 3.2 条，约为同产品其他问题（1.1 条/月）的 2.9 倍',
  rows: [
    { key: 'product_baseline', label: '对比同产品其他问题', text: '…', sparse: false },
    { key: 'mom', label: '月环比', text: '10 月 +2 条，11 月持平…' },
    { key: 'customer_mix', label: '客户构成', text: '高价值客户占 18%（2/11）…' },
    { key: 'source_resonance', label: '来源共振', text: '投诉 6 / 用后即评 3，低分与投诉同向…' },
  ],
  sourceIds: [/* 白名单同现有 sourceIdsFrom */]
}
```

- 全部为规则模板句但**带真数字与参照系**（对比才是洞察的最小单位）；`sparse` 时明确标注「基线样本不足，仅作方向参考」。

**`src/lib/topicAnalysis/markdown.js`**：新增「哪里不一样」导出段（P2 一起做，不留到 P4）。

### P2-3 测试

- `collectEvidence.test.js` 增用例：comparions 各信号的计算口径（同产品基线排除自身匹配、月环比、等级构成）；matched 为空/基线稀疏时的 `sparse` 标注。
- `buildTopicAnalysisChapters.test.js` 增用例：有 comparisons → 章+headline 生成；无 comparisons → 章缺失（P1 占位降级断言的 lib 侧对拍）。

---

## P3：LLM 判断层（llmInsight.js）

### P3-1 目标与调用合并

痛点①③④的核心解法：让 LLM 从「润色 3 句话」升级为「生产带引用的判断」。同时**合并现有两次 polish 调用**，LLM 总调用次数 3 → 2：

| 现状 | 处置 |
|---|---|
| `llmQualify.js`（语义拆分判定，temp 0，只判 split） | 保留不动（职责单一且已有白名单先例） |
| `polishTopicBriefWithLlm`（3 句话润色） | 并入 llmInsight 的 `conclusion` 产出 |
| `polishTopicAnalysisWithLlm`（叙事扩写 + rec text） | 并入 llmInsight 的 `narratives` 产出 |
| 新 `llmInsight.js` | 一次调用承担全部判断生成 |

### P3-2 新文件 `src/lib/topicAnalysis/llmInsight.js`

**输入**（禁止传全文工单，对齐 5.1 纪律）：`signalPack` 压缩 JSON（维度集中度、场景、**comparisons**、月桶）+ 8 条原话 + `semanticClusters`（若 llmQualify 已产出）+ 规则假说列表（id + statement + support）。

**输出契约**（与 11-18 报告 V2 focus 容器契约同构，解析层动刀前跑 `llmClient.test.js` 守卫）：

```json
{
  "insight": {
    "conclusion": "一句话结论，不超过60字",
    "confidence": "high | medium | low",
    "happenedNarrative": "发生了什么叙述，不超过400字",
    "whyHappenedNarrative": "机制叙述，150-250字，必须标明假设",
    "hypothesisOrder": ["hyp-journeyL2", "hyp-quota"],
    "clusters": [{ "label": "不超过16字", "quoteIds": ["r1"] }],
    "recommendations": [{ "id": "与输入相同", "text": "不超过120字" }]
  },
  "evidenceIds": ["T-1", "r2"]
}
```

**校验规则（llmInsight 内实现，独立可测）**：

| 约束 | 处理 |
|---|---|
| `evidenceIds` ⊆ `allowedEvidenceIdSet(brief)` | 白名单外整句丢弃；`conclusion` 无合法引用 → 整体回退 `decision.qualitative.text` |
| `hypothesisOrder` 只能重排输入假说 id，不能增删 | 非法 id 剔除；乱序则回退规则排序 |
| `clusters.quoteIds` ⊆ 原话 id | 剔除后 <2 条的簇丢弃（沿用 `applySemanticSplitResult` 先例） |
| `recommendations.id` 必须来自输入 | 未知 id 丢弃；文本超长钳制 |
| 数字、P 级、状态、角色、验证口径 | **LLM 不产出**——这些字段根本不进输入，无从改起 |
| 温度 0.2，`max_tokens: 8192`（11-18 实锤：推理型模型 reasoning 与正文共享预算，1600 必败） | 沿用现有两处 polish 注释的实测结论 |

**`generateReport.js` 编排改动**：`buildTopicBrief` 之后插入 `llmInsight` 调用（替代两次 polish），失败/未配置 LLM → 静默回退，brief 完整（即现状 P2 形态）。`buildBrief.js` 纯函数不动。

### P3-3 字段与消费

- 新字段 `brief.analysis.insight = { conclusion, confidence, narratives, hypothesisOrder, clusters, recDetails, llmApplied }`，随 brief 持久化。
- P1 已留好的消费点接线：L1 一句话判断优先 `insight.conclusion`（带「AI 判断」角标），回退 `decision.qualitative.text`；L2 原话簇优先 `insight.clusters` 的语义标签，回退规则簇；假说按 `hypothesisOrder` 排序；叙事填入对应章首。
- 旧报告：无 `insight` → 全部回退规则形态，页面完整（P1 降级断言覆盖此路径）。

### P3-4 测试

- 新增 `llmInsight.test.js`：白名单外引用丢弃 / 假说非法 id 剔除 / 簇 <2 条丢弃 / 长度钳制 / 整体解析失败回退（mock llmChatCompletion）。
- `llmClient.test.js` 批容器守卫必跑（解析层动了新容器形态）。
- `TopicBriefView.render.test.jsx` 补一档数据：有 insight 的 brief → AI 角标 + 语义簇标签出现。

---

## P4：行动化与收尾

- **建议卡消费 insight**：「为什么」行优先 LLM 具体化文本（`recDetails`），证据链锚点联动 L3；建议类型徽标保留规则产出（`REC_TYPE_LABELS` 不变）。
- **决策板 Next Step 强化**：主行动四格保持规则口径，`action.what` 下方补 LLM 结论的同义收敛文案（同一 evidenceIds），不新增字段。
- `markdown.js` 最终对齐：insight 章节导出（AI 判断标注）+ 旧报告无 insight 时的纯规则导出。
- 文档同步：`DESIGN-专题分析.md` §2.3 详情页结构、§7.3 决策规则 vs AI、§12.2 字段表更新（`comparisons` / `insight` / `llmApplied`）；§5 标题改为「LLM：排序 / 合并 / 改写 / 判断」。
- 全量回归：`npx vitest run src/lib/topicAnalysis/ src/components/topicAnalysis/ src/lib/llmClient.test.js` + typecheck 触碰文件零新增 + 真机三档数据目检（含 LLM 配置与未配置两态）。

---

## 风险与既知边界

| 风险 | 应对 |
|---|---|
| `TopicBriefView.layout.test.js` 重构即全红 | 预期重写非守卫报警；重写后保留 page-sticky-chrome / quote-list / ensureTopicAnalysis 防回归断言 |
| LLM 判断无中生有 | 输入端不给数字/状态/P 级；输出端白名单 + 引用强制；「没有合法引用的判断」整体回退 |
| LLM 调用次数膨胀 | 3 次合并为 2 次（qualify 保留 + insight 合并两次 polish） |
| 推理型模型 reasoning 吃预算 | max_tokens 8192，沿用 11-18 实测结论，不再试 1600/4096 |
| 旧报告显示不一致 | P2 对比章需重算才出现（signalPack 持久化无新字段）；P3 insight 同理——DESIGN 文档「常见情况」表登记 |
| 渲染层纯视觉行为单测够不着 | 折叠展开、锚点滚动、sticky TOC 高亮按纪律真机目检，交付说明显式声明 |
| 测试种子时间 | 本模块测试不种「今日」数据；若 generateJob 续跑用例涉及时禁 `toISOString`（11-21 实锤） |

## 验证与提交纪律（每阶段适用)

- 只跑受影响 vitest 子集，不跑全量；E2E 需用户明确指令。
- 同一文件多处 Edit 分条消息顺序发，落盘 grep 复核锚点。
- 不自动提交；commit 按惯例 feat/fix 收录更新动态，维护性改动标 `Changelog: skip`。
