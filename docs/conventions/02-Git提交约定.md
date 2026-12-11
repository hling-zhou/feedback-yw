# 02 · Git 提交约定

> 本项目不自动提交：修改文件后只改不提交，等用户明确说"提交"才执行 git commit（2026-09-09 用户约定）。
> 提交时遵守结合本项目 Conventional Commit 与更新动态机制整理的 commit-hygiene 规则（原始参考文件位于 AI 工具环境 ~/Downloads/commit-hygiene.md）。

## Commit Hygiene

Gate commits so the staged file set matches the user's intent and the message matches the staged diff. Use the repo's current Conventional Commit style. For a request to commit already completed work, do not rerun reviews or tests solely for the commit unless the user asks or a hook requires them; complete the verification required for code changes before committing.

### 1. Inspect

Run these in parallel before staging or committing. Treat the diffs as the source of truth; do not reread business code to guess what changed.

- `git status`
- `git diff` and `git diff --staged`
- `git log -8 --oneline`

If there is nothing to commit, stop. Do not create an empty commit.

### 2. Classify every path

| Class | Meaning | Action |
|---|---|---|
| intended | Matches the user's request for this commit | Eligible to stage |
| leftover | Unrelated dirty files, old debug output, drafts | Exclude; name them in the reply |
| secret | `.env`, `credentials.json`, tokens, keys, secrets | Exclude; warn by name. If the user asks to commit them, refuse |

Never stage leftover or secret paths.

### 3. Accuracy gates

Stop and ask; do not commit if any gate fails:

- **One intent.** Import-parser work mixed with an unrelated UI refactor is two commits. Ask whether to split.
- **Message ⊆ staged diff.** Every claim in the message must be provable from the staged diff. "Fix password parsing" is invalid if the staged diff has no parsing change.
- **Message does not describe unstaged work.** Unstaged or excluded files stay out of the message.

### 4. Stage and commit

- Stage only named paths. Never `git add .`, `git add -A`, or `git add -i`.
- Message: use `<type>(<scope>): <summary>` for the subject (for example `fix(import): ...`); use a concise body to state **why** when needed. The subject and body must match the staged diff. Pass a multiline message via HEREDOC.
- Do not push.
- Do not amend unless the user explicitly asked and the existing amend safety conditions are met.
- If a hook rejects the commit, fix the issue and create a **new** commit. Do not amend.
- After the commit, run `git status` and confirm the intended files landed and leftovers remain unstaged.

### Message examples

Good (matches a focused staged diff):

```text
fix(import): Keep password out of parsed row payload

The password is only needed to open the file. Storing it on each row
made later merges treat it as a data field.
```

Bad (vague; not provable from any specific diff):

```text
Update files and fix bugs.
```

Bad (message wider than one intent, or names files that should not be in this commit):

```text
Add password support, refactor catalog panel, and update resume draft.
```

## 项目附加提交约定

- **不 push**：push 仅在用户明确指令时执行（11-10 实例：本地领先 origin 多个 commit 常态化存在）。
- **commit 消息标准形态（12-12 拍板，09218ba 先例）**：`fix(workbench): 【洞察工作台】【性能优化】用后即评整月拉取 47.6s 修到秒级`——Conventional 前缀 + 【功能】【类型】双标签混排。机制依据：whats-new 的 SUBJECT_RE title 组 `(?<title>.+)` 使【】标签随标题原样收录，**纯【】开头格式不被解析**（parseConventionalSubject 返回 null，overrides 通道在解析之前、救不了解析失败）。选型规则：type 用 feat/fix（默认收录集，perf 需 includeImprovement 开关）；scope 对齐 SCOPE_TO_MODULE（workbench→洞察工作台）；功能【】须产品界面真名（埋点映射单源 src/lib/usageModuleMap.js 原文照抄）。字数指标照 commit-cn：标题整行 ≤72 码点、【】后 ≤40 字、body ≤8 行（空行也数）、每行 ≤72——收录断言已由 commit-msg hook 自动执行（`scripts/commitMsgGate.mjs`，12-12 立项，hook 薄壳 `.git/hooks/commit-msg`；纯【】/零标签/超字数/收录断言失败四类形态拦截，红绿自证 + 真机自证，详见 README 守卫索引）。**裁决纪律：任何"仓库硬约束让位 cn 格式"的判断须先实测约束真实存在；让位的只是格式外壳，cn 的字数/现象写清/产品视角指标仍逐条对照。**
- **amend 仅限用户明确指令**（如补 trailer），且仅限未 push 的提交。
- **更新动态只收录 feat/fix**（11-11 拍板）：chore/docs/test 等类型代码层天然不收录（`WHATS_NEW_INCLUDED_TYPES = new Set(['feat','fix'])`），**无需加 skip trailer**；`Changelog: skip` 只用于"会被收录但属维护性质"的 feat/fix（如纯改名/重构/构建修复类）。whats-new 由 prebuild 生成，范围 `scripts/whats-new.since..HEAD` 勿前移；`commitToWhatsNewItem` 可 node import 实测验证一条 commit 是否会入选。先例：a6e8403 全局改名 feat 带 `Changelog: skip`。
- **更新动态类别语义判据（12-06 拍板成文）**：type 前缀决定读者看到的类别，提交时按判据选型、骑墙时按规则裁决：
  - `feat`（新功能）= **用户此前没有的能力或行为**——用户操作后出现此前不存在的东西（全新入口/全新产物/全新行为模式）。
  - `fix`（问题修复）= **既有功能未按预期工作**——含线上 bug、口径错误、静默失败、错误结果、已知缺陷修补。
  - **骑墙规则**：「重设计 / 口径修正 / 行为收紧」类改动**默认 fix**（用户关心的是「行为变了、此前是错的」），只有全新入口或全新产物才用 feat。先例：12-06「手动触发即深读」当时写 feat 属边界案例（接通的是一直存在但未生效的设计意图，可argue为 fix）。
  - **显式声明优先**：commit body 尾加 `Changelog: feature|fix|improvement` 可**覆盖** type 推断的类别（与 skip/show 同构；适用于边界案例，提交时显式声明不再靠前缀猜）。类型仍须是 feat/fix 才默认收录，类别声明不改变收录规则。
- **纯改名批的"非改名行"核对方法**（11-10 沉淀）：diff 的 -/+ 行整行含新旧词（替换对），逐文件 `grep -cv` 会产生残留计数错觉；正确做法 = 过滤"含任一词"的行后看剩余是否为空 + 抽查大 diff 文件人工确认。
