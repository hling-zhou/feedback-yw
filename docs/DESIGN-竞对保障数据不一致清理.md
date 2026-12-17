# DESIGN · 竞对保障·数据不一致清理

> 需求源：`data/竞品对标-脏数据清理保障/【竞对保障】数据不一致清理.md`（zhangnan 撰写）。
> 样例数据：`data/竞品对标-脏数据清理保障/脏数据.xlsx`（234 行 × 95 列，2026-12-06 批次）。
> 状态：**设计定稿待开工**（2026-12-07 与需求方逐项对齐拍板，落盘存档；开工以用户指令为准）。

## 0. 需求方拍板速览（2026-12-07 对齐）

| 项 | 拍板 | 备注 |
|---|---|---|
| 拉取时机 | 每天 **18:00 自动单次** + 页面**手动拉取**按钮兜底 | 无自动重试窗口（22:25 拍板） |
| 处理状态可否改判 | **不可改判**——一旦反馈定格 | 点前二次确认弹窗；admin 有重置后门（22:29 拍板） |
| admin 后门 | 重置为"待处理"，**仅 admin 可见可用** | 22:29 拍板 |
| 二次确认弹窗 | 加（防误触） | 22:29 拍板 |
| 处理操作权限码 | **复用 editRecord** | 22:28 拍板，判据表标准答案（业务记录一次性处理） |
| IMAP 授权码 | 页面配置、脱敏存储，**不硬编码进代码** | 需求文档中的授权码不进代码，部署后页面粘贴 |
| 页面菜单名 | **竞对·数据不一致清理**（01:09 拍板缩短）；菜单项**下方加分割线**（与上方 API巡检组对称收口） | 22:34 原拍板"竞对保障·数据不一致清理"；01:09 修订 |
| 手动拉取窗口 | 默认**只拉当天**；body 传 **force=true 时拉前一天补漏**（昨天+今天两封窗口） | 22:40 拍板当天口径；23:38 增补 force 前一天选项 |
| Excel 手动上传导入 | **保留为备用通道**（页面"导入"入口 + `/api/dirty-data/import`，import 权限） | 22:40 曾砍；00:21 拍板恢复——邮件拉取故障时页面兜底 |
| 邮件功能 | 存量催办提醒邮件（第 7 节）：**落库成功即发**（不设固定发送时间）；平静日默认发简报；中/高优先级点名表 | 00:41/00:46 拍板 |
| 详情抽屉组序 | 资源信息 → **巡检与稽核判定（合并版）** → 账号与客户 → 处理反馈 → 原始字段全量（折叠） | 22:40 拍板六组；**12-10 拍板五组**（组2+3 合并：判定结论与底层明细同属一次稽核的证据链，VPC_hed3 案例排障动线） |
| 优先级多组冲突 | 账号同时在高/中组 → 取更高 | 需求原文 |
| 映射存储 | meta 可配置（页面可改），未映射 type 进"其他"兜底 tab，不静默丢弃 | 设计默认，如异议随时改 |

## 1. 总体架构

```
外部系统（竞对巡检平台）
   │  每天 ~18:00 发邮件：主题「竞品账号不一致数据」+ 附件 Excel
   ▼
IMAP 拉取（imapflow，18:00 调度 + 手动兜底）
   │  主题含关键词 + 当天日期过滤 → xlsx 解析 → 95 列 raw
   ▼
去重入库（dedup_key 唯一，INSERT OR IGNORE）
   │  键 = pool_id|resid|resname|user_id|type|资源创建时间（12-10 拍板去 reason 段——判定描述非资源身份，随巡检波动；先例：VPC_hed3 4 天内 reason 从「已删除」变「;」）
   ▼
新页面 /competitor-dirty「竞对·数据不一致清理」
   │  产品 tab（映射驱动）→ 统计卡片联动筛选 → 列表（优先级降序）→ 详情抽屉
   ▼
处理反馈（editRecord）：不予修复/已清理/无法清理（不可改判 + 二次确认）
                     admin 重置后门（requireAdmin）
```

- 邮件拉取、调度器、配置存储全面对齐 `patrolEmailIngestion.js` 先例（独立 meta 配置 + setImapClientFactory 注入测试 + 调度 arm 模式）。
- 优先级**不落库**——查询时按当前"关注的账号"配置动态计算，配置改动即时生效，无快照迁移负担。

## 2. 数据库设计（1 表 + 3 meta）

### 2.1 主表 competitor_dirty_records（单表累积，不分批次）

| 列 | 类型 | 说明 |
|---|---|---|
| id | INTEGER PK | |
| dedup_key | TEXT UNIQUE | **12-10 拍板 A′**：`pool_id\|resid\|resname\|type` 4 段规范化拼接。演进：7 段 → 6 段（去 reason：判定描述非资源身份，VPC_hed3 4 天内「已删除」→「;」）→ 4 段（再去 user_id/资源创建时间：28583 行实测——ct 跨日一有一空判不同键致 hed3 双行、user_id 510 组漂移全是「空 vs 有值」漏采且真换账号 0 组）。剥离三段转为**字段级时效合并**：命中已有行时 reason/resource_create_time/user_id+user_name 按「空不覆盖、有值覆盖」更新（新有值=最新巡检判定；新空值不冲掉已有值），raw_json 保首次导入档案不更新 |
| pool_id | TEXT | 去重键成员 |
| group | TEXT | 列表"待定"列 |
| resid / resname | TEXT | 去重键成员；resid 列表可点击（hover 变蓝） |
| type / main_type | TEXT | 去重键成员（type）；main_type 已含"安全组规则→安全组"归集 |
| reason | TEXT | 去重键成员；原样存，可能为空/多段分号串 |
| user_name / user_id / user_create_time | TEXT | user_id 不再进键（12-10 A′）；命中合并时按「空不覆盖、有值覆盖」更新（510 组空值漏采补全）；user_name 随 user_id 成对同步；user_name 参与优先级判定 |
| resource_create_time | TEXT | 21 个 *_create_time 中有效值的直列化（不再进键，12-10 A′）；命中合并时空不覆盖；便于核查与排障 |
| customer_name / customer_id | TEXT | 详情抽屉用 |
| pool_name / region | TEXT | 列表展示 |
| status | TEXT DEFAULT 'pending' | pending / ignored（不予处理）/ cleaned（已清理）/ uncleanable（无法清理） |
| status_updated_by / status_updated_at | TEXT | 操作人（用户名）+ 时间 |
| pushed_at | TEXT | 推送（导入）时间，ISO 格式；列表排序 + 页头「最近新增记录」=MAX(pushed_at)（只在新记录入库时变化，12-17） |
| email_date | TEXT | 来源邮件日期（当天过滤依据） |
| raw_json | TEXT | 95 列全量原文 JSON；详情抽屉 + 一键复制数据源 |

建表走 businessDb 启动迁移（patrolMigration 幂等模式），不手工建。

**状态机**（不可改判）：

```
pending ──(不予修复)──▶ ignored
pending ──(已清理)──▶ cleaned
pending ──(无法清理)──▶ uncleanable
ignored/cleaned/uncleanable ──(admin reset)──▶ pending   [仅此回边]
```

### 2.2 meta 三把

| 键 | 内容 | 初始值 |
|---|---|---|
| `competitor_dirty_email_config_v1` | enabled / imapHost / imapPort / imapUser / imapTls / imapAuthCode / subjectKeyword | user=`zhangnan1@cmss.chinamobile.com`，host=`imap.cmss.chinamobile.com`:993 TLS，subjectKeyword=`竞品账号不一致数据`；**authCode 默认空**，部署后页面粘贴 |
| `competitor_dirty_watched_accounts_v1` | `{high:[], medium:[], low:[]}`（01:05 拍板：低组显式可维护；**12-12 拍板：取消兜底低——只有列入低组的账号才标低**） | 高：`csb_zhuanxiang_test_yuyun2`、`zlglb_hyyzz_test_hejing01`；中：`csb_iass_test_chengyueying`、`zlglb_hyyzz_test_zhangruncheng02`（需求原文初始值）；低：初始空；三组都未命中=未标记（null，列表灰「未标记」、不属任何优先级筛选、导出列「未标记」、排序最后）；同账号多组取更高 |
| `competitor_dirty_type_product_map_v1` | `{ main_type → product }` | 见 §2.3 拍板映射 |

### 2.3 main_type → 产品映射（2026-12-07 需求方逐项拍板）

| 产品 | main_type | 样例条数（234 全量核对） |
|---|---|---|
| 虚拟私有云 | 安全组（含安全组规则88）、网络、路由器、port、子网、对等连接、az_connections | 203 |
| 弹性公网IP | 共享带宽、QOS_POLICER、QOS_IP_POLICER、独立带宽、fip_dummy | 30 |
| 云组网 | 专线 | 1 |

- 归属依据：22:25-22:27 逐项拍板——QOS 限速作用于公网带宽/IP（EIP）；fip=floating IP（EIP）；az_connections 对齐对等连接归 VPC；专线归云组网；对等连接归 VPC。
- **未映射 type**：进"其他"兜底 tab，不静默丢弃；页面映射配置弹窗可补映射。
- tab 顺序：虚拟私有云、弹性公网IP、云组网、其他。

## 3. 后端设计

### 3.1 文件与职责

| 文件 | 职责 |
|---|---|
| `server/dirtyDataRepository.js` | 建表迁移（幂等）+ 导入去重、列表分页查询、详情、状态更新、统计聚合、配置三把读写 |
| `server/dirtyDataEmailIngestion.js` | IMAP 拉取（imapflow+mailparser）→ 主题+当天过滤 → xlsx 解析（xlsx 包）→ 去重入库；内嵌 18:00 调度器（startDirtyDataEmailScheduler）+ 手动拉取 runDirtyDataEmailIngestion({trigger:'manual', force}) |
| `server/routes/dirtyData.js` | 路由注册 registerDirtyDataRoutes(app) |
| `server/index.js` | +1 行启动调度器（对齐 startPatrolEmailIngestionScheduler 先例） |

### 3.2 路由清单与门控

| 路由 | 方法 | 权限 | 说明 |
|---|---|---|---|
| `/api/dirty-data/records` | GET | view | 列表：product tab 筛选（映射驱动）、status 筛选、priority 排序（关注账号动态算）、pushed_at 降序、分页 |
| `/api/dirty-data/records/:id` | GET | view | 详情：raw_json 全量 |
| `/api/dirty-data/stats` | GET | view | 统计卡片：总数/不予处理/待处理/已清理/无法清理（按当前 tab 产品过滤）；总数=其余四项之和 |
| `/api/dirty-data/records/:id/status` | PATCH | **editRecord** | 处理反馈三态；status≠pending 时 409（不可改判）；记 status_updated_by/at |
| `/api/dirty-data/records/:id/reset` | POST | **requireAdmin** | 重置为 pending（后门）；清空 status_updated_by/at |
| `/api/dirty-data/email-ingestion/fetch` | POST | manageTags | 手动拉取（对齐巡检邮件手动拉取同构门控）；默认当天，**force=true 拉前一天补漏**（23:38 拍板） |
| `/api/dirty-data/email-config` | GET/POST | manageTags / admin | IMAP 配置；GET 脱敏回显（授权码不回明文） |
| `/api/dirty-data/email-config/send-test` | POST | admin | 预留：连接测试 |
| `/api/dirty-data/watched-accounts` | GET/POST | manageTags | 关注账号两组增删 |
| `/api/dirty-data/type-product-map` | GET/POST | manageTags | 映射配置读写 |
| `/api/dirty-data/import` | POST | **import** | **Excel 手动上传导入（00:21 拍板恢复为备用通道）**：multipart 上传 xlsx → 走与邮件附件同一条解析+去重入库链路（pushed_at=上传时刻，trigger 标 manual_upload）；邮件拉取故障时兜底，日常不用 |
| `/api/dirty-data/export` | GET | view | **导出 xlsx（12-10 拍板 a）**：product 参数按 tab 全量（忽略状态/搜索筛选）；97 列 = 优先级+状态前置 + 导入表 95 列原序（是否清理剔除，12-10 拍板「与状态重复」）；文件名 `竞对脏数据_<产品>_<本地日期>.xlsx`；审计 competitor_dirty.export |

- 权限判据（07 判据表）：处理反馈=业务记录一次性处理 → editRecord（11-20 判据先例：巡检失败组处理反馈）；拉取/配置/账号/映射=配置资产 → manageTags；重置后门按项目 requireAdmin 硬编码惯例（对齐"巡检手动处理触发"）。
- 写路由登记表（07 文档 §路由清单）+ gateConsistencyGuard 同步登记。

### 3.3 拉取与解析细节

- IMAP：独立配置（不复用巡检邮件的配置——账号不同）；setImapClientFactory 注入测试，生产 imapflow。
- 过滤：主题含"竞品账号不一致数据" + 邮件日期窗口——18:00 调度固定拉当天；手动拉取默认当天，body force=true 时扩为昨天+今天（补漏前一天，23:38 拍板；去重键兜底重复导入风险）；发件人默认不做白名单（巡检先例有白名单，这里拉取目标账号唯一，主题+日期已够；如需再加）。
- 附件：xlsx 解析（项目已有 xlsx 包），sheet 首个；列名以附件表头为准（95 列全存 raw_json，取用字段白名单直列）。
- 推送时间 pushed_at = 入库时刻（后推送显示在前面 → 排序键 pushed_at DESC, id DESC）。
- 页头双时间（12-17 拍板，替代原单一「最新数据时间」）：「最近新增记录」= MAX(pushed_at)，精确到秒展示；「最近拉取」= 拉取状态 meta 的 lastFetchAt（最近一次拉取正常跑完的时间）。并列的理由：pushed_at 只在新记录入库时写入，当天邮件里的记录全部重复或全部被关注清单过滤时，MAX(pushed_at) 不变——只看它会把「拉取正常但无新增」误读成「数据停在几天前」（12-17 线上实况：15 号邮件正常拉取，页面仍显示 13 号）。两项同显后一眼可辨。注意：拉取整体失败（如邮箱连不上）时异常直接抛出、状态不写入，「最近拉取」停留在上一次成功跑完的时间——页头不能反映拉取失败；lastResult='partial'（有单封邮件处理失败）时随拉取时间显示「部分邮件处理失败」。手动导入（备用通道）只更新「最近新增记录」，不更新「最近拉取」。
- 去重语义（12-10 A′）：INSERT OR IGNORE(dedup_key)——同键记录不重复插入；命中已有行时 reason/resource_create_time/user_id+user_name 字段级时效合并（空不覆盖、有值覆盖），raw_json 保首次档案。同推送内与历史跨推送重复都不导入，与需求"不重复导入"一致。
- **关注账号过滤器（12-12 拍板 A+回显；方案 1 读视图扩展）**：写通道 `insertDirtyRecords` 按 watched 清单（meta `competitor_dirty_watched_accounts_v1`，部署端为准）过滤——user_name 不在 high/medium/low 任一组的记录**不入库**；三通道（邮件拉取/Excel 导入/后台种子）共用同一过滤入口。默认开启（`filterByWatched !== false`），测试种子可显式关。**回显不静默**：insert 返回 `filtered`（条数）+ `filteredAccounts`（账号→行数名单）；邮件链路聚合为 `totalFiltered` + `filteredAccounts`；前端拉取/导入提示语带「关注账号过滤 N 条（清单外 M 个账号）」。**读视图过滤（方案 1，12-12 拍板）**：`watchedScopeFilter` 统一给四个读通道（列表/统计/详情/导出行）加 `user_name IN (三组并集)`——存量清单外行保留在库但全站不可见（列表/stats/提醒邮件/导出/详情深链同口径），清单加回账号即恢复显示（可逆）；清单全空不滤（防全隐）。写拦新入库、读拦存量——两侧同一 watched 真源。

## 4. 前端设计（/competitor-dirty）

### 4.1 菜单与路由

- AppShell：leaf「竞对·数据不一致清理」，位置 API巡检组 divider 之后平级（问题与举措之前），**菜单项下方再加一条 divider**（01:09 拍板：上方已有 divider 收口 API巡检组，下方对称加 divider 把本模块与后续菜单项分组隔开），默认全角色可见（11-02 拍板，不入 ROLE_HIDDEN_ROUTES）。
- router.jsx：`{ path: 'competitor-dirty', element: <CompetitorDirtyData /> }`。
- 埋点：usageModuleMap.js USAGE_PATH_RULES + LABELS/GROUPS 同步登记（漏登记守卫拦红）。

### 4.2 页面结构（Feedbacks.jsx 先例 + 页面UI规范）

```
page-card
 ├─ 页头：标题 + 双时间（最近拉取 / 最近新增记录）+ [手动拉取] [补拉前一天] [导入(备用)] [关注的账号] [IMAP配置] [产品映射]
 ├─ 产品 Tabs：虚拟私有云 | 弹性公网IP | 云组网 | 其他   [映射驱动]
 ├─ 统计卡片×5：总数/不予处理/待处理/已清理/无法清理（点击→状态筛选联动）
 └─ 列表（page-card 内白底工具条形态，非 page-sticky-chrome）
     列：优先级 | 资源池(pool_name) | 待定(group) | 资源(type) | 资源id(resid) | 资源名称(resname) | 原因(reason) | 账号名称(user_name) | 操作
     排序：优先级(高>中>低) → pushed_at DESC → id DESC
     hover：resid 变蓝、整行可点 → 详情抽屉
```

### 4.3 操作列与状态展示

- **pending 行**：三个文字按钮——不予修复/已清理/无法清理；点击弹二次确认（Modal.confirm："确认标记为已清理？此操作不可撤销"）。
- **已反馈行**：对应色文字 + 操作人 + 时间（ignored 灰 / cleaned 绿 / uncleanable 橙），无按钮。
- **admin 额外视角**：已反馈行追加"重置"小链接（requireAdmin 前后端双层门控），同样二次确认。

### 4.4 详情抽屉（95 列分组方案，组序 22:40 拍板）

信息层级自上而下：**先看"是什么资源、为什么不一致"（①②），再查"各底层现状"（③），然后"谁的责任域"（④），最后"处理到哪一步"（⑤）**；全量原文折叠兜底（⑥）。

| 组 | 字段（12-10 拍板：标签中文化 FIELD_LABELS 单源，键=原始英文可追溯；组序六组并五组） |
|---|---|
| 1 资源信息 | pool_name 资源池, region 资源池层级, pool_id 资源池 ID, group（**维持英文**，12-10 拍板：值域 0/2 无权威解释）, type 资源类型, main_type 主资源类型, resname 资源名称, resid 资源 ID, main_resid 主资源 ID, parent_type 父资源类型, parent_resid 父资源 ID（op_name 移组3，12-10 拍板） |
| 2 巡检与稽核判定（**12-10 拍板合并原组2+组3**：判定结论+时间+底层明细同属一次稽核的「结论+证据」；VPC_hed3 案例排障动线） | 判定结论：is_correct 资源稽核是否正常（资源级整体一致性）、is_field_correct 字段稽核是否正常（字段级逐项比对）——**三态渲染** 1→绿是/0→红否/-1→灰—（不涉及）/空→无数据（12-10 用户口径：结果也是是/否/不涉及）；reason 不一致原因（**分号拆段**展示，纯分号留空显—，VPC_hed3 会话实证原因码分号分隔）；extra 附加信息。巡检时间：check_time 巡检时间 / check_date 巡检日期 / min_check_date 首次发现日期（**Excel 序列数可读化换算**，如 46362.15→2026-12-06 15:38；原始形态为可读字符串，序列数是导出转换产物，换算零语义风险）。底层状态明细表（原组3 全套并入）：底层名（**中文显示名单源 UNDERLAYS**：BCoP OpenStack/SC Core·贝尔/…/云专线/TR/ZY 设备；tr/zy_device 无对照依据保留原文） \| 是否为(is_*) \| 是否使用(is_*_used) \| 是否删除(is_*_deleted) \| 创建时间 \| 可用区；默认只显示有值，开关"显示全部" |
| 2a used 语义澄清（12-10 拍板，**必须写进 Tooltip**） | 「是否使用」指**该底座系统是否参与本池对账比对（池级部署）**，不是资源运行状态在用——「是否为=否」与「是否使用=是」可同现（该底座参与了比对但查无此资源；两批 445 行 463 格悖例实证，「资源在用」字面解读被证伪；VPC_hed3 会话：is_neutron_bell=0 但 used=1）。两候选最终语义（池级部署配置 vs 动态比对范围）待对账服务源码确认 |
| 3 账号与客户 | user_name 账号名称, user_id 用户 ID, **op_name 操作账号名（12-10 移入——VPC_hed3 会话：订购/开通操作者，语义属账号域）**, customer_name 客户名称, customer_id 客户 ID, customer_level 客户级别, cust_tag 客户标签, user_mark 用户标记, is_user_deleted 用户是否删除, user_create_time 用户创建时间, user_modify_time 用户修改时间, tenant_id 租户 ID |
| 4 处理反馈 | status、status_updated_by、status_updated_at、来源邮件日期 |
| 5 原始字段全量（折叠） | 95 列原样键值平铺兜底（**英文 JSON 原文不动**，翻译层在组1-4 展示标签） |
| 2b 四态显示规则（23:52 拍板 + 00:03 色彩收敛 + 12-10 措辞统一，样例 234 行实测依据） | is_* / *_used 取值四态显示：**1=是（绿 pill）；0=否（红 pill）；deleted=1=已删除（红 pill 文字标签）；-1=—（不涉及，12-10 措辞统一）；None=空→无数据**。实测分布：is_* 全列 1/0/-1/None = 1033/4212/4115/468；0 与 -1 必须区分——0=底层明确没有此资源（不一致排查的疑点所在），-1=该底层对此资源类型不涉及（如 sc_core 对全批 234 行恒 -1、is_nat 仅 QOS 类 18 行=1 其余 -1）。is_bcop_openstack_deleted=1 的 11 行其 is_bcop_openstack 全=0（23:50 实测）→ 红色 pill 文字显示**"已删除"**（曾存在于 openstack、已被删除）。is=1 行的 create_time 才有值（bcop_openstack 107 行=1 中 85 行有时间、22 行缺失原样显示空） |
| 2c 字段语言（12-10 拍板更新） | 抽屉字段标签**中文化**（FIELD_LABELS 单源，键=原始英文 hover 可追溯）；组5 原始 JSON 保持英文原文（23:50 旧拍板"全部保持英文"由 12-10 中文化取代） |
| 头部 | 标题（resname）后跟**状态标签**（待处理=中性、不予处理=灰、已清理=绿、无法清理=橙，与列表操作列同色语义）+ 一键复制全部（raw_json 格式化文本，navigator.clipboard）+ 底部固定操作栏（同列表三操作） |

is_* / *_used / *_create_time 三元组取值语义见上表 3a/3b 行（四态显示规则，23:52 拍板）。

### 4.5 「关注的账号」弹窗（01:05 拍板：三组都页面可维护）

- **高/中/低三组列表，全部页面可维护**（组内输入添加、删除）——低组不再隐式（原设计"未列入=低"改为显式低组可增删）。
- 判定优先级：user_name 命中高组→高；命中中组→中；命中低组→低；**三组都未命中→低**（兜底仍为低，与需求原文"其他都为低"一致）。
- 同账号多组出现取更高（高>中>低，后端判定，前端保存时提示冲突）。
- 数据结构：`{high:[], medium:[], low:[]}`；初始值——高：csb_zhuanxiang_test_yuyun2、zlglb_hyyzz_test_hejing01；中：csb_iass_test_chengyueying、zlglb_hyyzz_test_zhangruncheng02；低：空（显式低组初始为空，未配置账号走兜底也是低，两路径同结果）。
- 优先级实时生效（不落库），列表/统计即时重算。

### 4.6 IMAP 配置弹窗

- 字段：enabled 开关、host、port、TLS、账号、授权码（写入明文存 meta、回显脱敏）、主题关键词。
- 对齐巡检邮件配置弹窗先例形态。

## 5. 测试与验证

| # | 任务 | 验证 |
|---|---|---|
| T1 | repository + 迁移 + 配置 | 单测：建表幂等、去重键、状态机（pending→三态、非 pending PATCH 409、admin reset 回 pending）、统计聚合、映射/账号配置读写 |
| T2 | 邮件拉取 + 调度 | 单测（mock IMAP factory）：主题/日期过滤、xlsx 解析、去重入库、幂等、调度时间 18:00 计算 |
| T3 | 路由 + 权限 | 路由测试：viewer 无 editRecord 403、非 admin reset 403、已反馈再反馈 409、脱敏回显 |
| T4 | 前端页面 | renderToStaticMarkup 渲染测试 + 埋点守卫/权限守卫/UI 守卫全绿 |
| T5 | 收尾 | typecheck 零新增、受影响 vitest 子集全绿、真机确认声明 |

## 6. 边界与已知决策

- **邮件迟到/缺失**：18:00 单次拉不到则当天无新数据，用户手动拉取补（拍板：不做重试窗口）。
- **同一天多封邮件**：都拉取入库（去重键兜底），pushed_at 各自记录。
- **不可改判**：唯一回边是 admin reset；前端二次确认；后端 409 拦截为强约束（前端隐藏不作为安全边界）。
- **优先级动态计算**：关注账号配置改动对存量记录即时生效（无快照列），避免配置变更触发重跑。
- **云组网 tab 数据少**（样例仅 1 条）：tab 保留，空态照常。
- **reason 为空**：列表原样显示空（不做"无"填充——字段原样语义）。
- **关注账号过滤器写读双拦**（12-12 方案 1）：写通道拦新入库 + 读通道拦存量可见性（四个读通道同口径）；清单外存量保留在库、全站不可见、加回清单即恢复（可逆）。清空重拉不再是推荐路径（拉取窗口只有当天+昨天，更早历史重放不回来）；admin 一键清空仍可用作彻底清理兜底。
- **导出→线下改状态→回导闭环（12-10 拍板）**：导出表「状态」列（页面五态同词）可线下直改后经 assess-import 回导——待清理→仅评估段；不予清理→评估出口即终态；已清理/无法清理→两段一次写全。保护：终态行导入不翻案（与页面同规则，reset 是 admin 唯一回边）；待清理行拒收评估类值（防改判）；未评估行四类全收。无状态列/值不识回落「是否清理」老路（12-09 BCOP 形态一行不动）。
- **脱敏**：本页数据为内部测试账号/资源，无客户敏感信息（customer_name 为内部组织名），暂不接入脱敏管道；如后续接入真实客户数据再立项。
- **授权码**：页面配置，GET 永不回明文（脱敏 `****`），POST 传空=不变更。

## 7. 处理提醒邮件（00:31 拍板内容规则）

学巡检日报骨架（收件组/通道复用 Settings·邮件 tab 既有体系、build/render/send 三段分离、每日幂等、审计+状态 meta），内脏不同：巡检报"昨天发生了什么"，本邮件报"**至今还有多少没处理**"（存量催办口径——单表累积天然支持）。

### 7.1 触发与配置

- 触发链（00:46 拍板：**拉取落库成功即发，不设固定 18:30 等待**）：18:00 调度拉取 → 入库去重完成 → **同链路直接构建摘要并发送提醒**；平静日简报**默认发**（00:46 拍板确认）。拉取失败时不发（次日随下次成功拉取发）。
  - 实现：发送函数由拉取链路末尾触发（同一事务提交后调用），不建独立 timer——比巡检的"固定 10:30 timer"更简单，天然无"拉取延迟错过发送窗口"问题。
  - 手动拉取（含 force 前一天）：落库成功**同样触发发送**（补拉到的数据即时提醒，trigger 标 manual_fetch）。
  - 手动"发送测试"：不依赖拉取，直接按当前存量构建发送（trigger 标 manual）。
  - 平静日语义相应调整：**"落库成功"即触发**，与当日是否全部处理完无关——"今日新增 0 条"时也会发（内容按 ⑤ 平静日模板）；如需"无新数据不发"另说。
- 配置 meta `competitor_dirty_report_config_v1`：enabled / groupIds（收件组）/ channelId（发信通道）/ includeQuiet（平静日是否发简报，默认发）。**无 sendTime 字段**（00:46 拍板移除固定时间）。
- 页头加「提醒设置」弹窗（选组、选通道、开关、发送测试）；收件组/通道**零新增维护界面**。
- 幂等（00:46 口径）：按**"每次落库成功"**计一次发送机会，不按日去重——同一天两次拉取成功（如 18:00 + 手动补拉）发两封；若希望同日多封合并，改回"lastSentDate=今天则 skip"，默认前者（数据到即提醒，符合"能拿到最新数据就发"的拍板意图）。

### 7.2 主题与正文规则（00:31 修订版）

**主题**：`【竞对保障】数据不一致待处理提醒 · {date} · 待处理 {pending} 条`

**正文结构**（HTML，system-ui + 左边框提示条，同巡检视觉）：

```
① 总览行（蓝条）
   存量记录共 {total} 条，其中待处理 {pending} 条；今日新增 {todayNew} 条
   （高 {highNew} / 中 {mediumNew}——00:41 拍板：总览行的今日新增也标注高/中分项；
    低不单列，{todayNew} 含低优先级，高/中分项仅非零时显示，全零则不显示括号）。

② 优先级点名表（00:33 拍板：中、高都点名、账号多改用表格；仅当高或中有待处理时显示）
   优先级 | 待处理 | 涉及账号
   高     | 4      | csb_zhuanxiang_test_yuyun2（3）、zlglb_hyyzz_test_hejing01（1）
   中     | 25     | csb_iass_test_chengyueying（25）
   低     | 185    | （不点名，只报数）
   —— 高、中逐账号点名（带各自待处理条数）；低不点名只报总数；
   点名行直达链接：/competitor-dirty?priority=high|medium&status=pending
   置顶橙条改薄提示条："高/中优先级待处理 {high+mediumPending} 条，详见表"

③ 产品分布表（每行一个产品 tab；"其他"tab 有数据才显示该行）
   产品 | 总数(今日新增+{n}) | 待处理(高/中) | 已清理 | 无法清理 | 不予处理
   —— 今日新增数字标在产品行"总数"列旁（00:31 拍板：新增必须落到产品维度，
      ① 总览行的今日新增是全量合计）
   —— 待处理列同时标注该产品内高/中优先级分布（00:34 拍板）：
      形如 "189（高 3 / 中 25）"——高/中分项并列在待处理数字后括号内；
      该产品高/中均为 0 时只显示总数不显示括号；
      高/中有非零时该数字用警示色，与②点名表呼应（数字同源：同一聚合查询）

④ 处理入口链接（getPublicAppUrl 拼接）

⑤ 平静日（pending=0）：绿色结论行"存量 {total} 条已全部处理完毕" + 产品分布表（今日新增照标），
   不发点名表
```

**数字同源**：全部调 stats 聚合（与页面统计卡片同一函数同一口径）——邮件与页面数字永远一致；②点名表与③产品表的高/中分项来自同一聚合（按 product × priority 双维分组），两表数字互恰无矛盾。

**今日新增口径**：pushed_at 落在当天（本地日期）的记录数；产品维度新增 = 该产品 tab 内 pushed_at 当天的记录数。

### 7.3 修订记录（00:31~00:34）

1. ① 总览行简化——原稿"待处理 214、已清理 8、无法清理 6、不予处理 6"状态拆分与产品表重复且信息不清，改为只报总量与待处理（状态拆分看产品表）。
2. 资源池 TOP5 表删除（00:31 拍板不需要）。
3. 产品表增加"今日新增"标注（00:31 拍板）。
4. ② 改为优先级点名表——中、高都点名且账号多，文字列举改表格（00:33 拍板）；高/中逐账号带条数，低只报总数。
5. ③ 产品表"待处理"列增加高/中分项标注，形如"189（高 3 / 中 25）"（00:34 拍板）。
6. ① 总览行"今日新增"也标注高/中分项，形如"今日新增 234 条（高 4 / 中 25）"（00:41 拍板；分项按当日 pushed_at 记录的优先级动态计算，非零才显示）。
