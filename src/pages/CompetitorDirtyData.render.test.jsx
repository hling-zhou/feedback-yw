import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 竞对·数据不一致清理页面守卫（12-06）：
 * 真渲染冒烟（挂载不炸/页头/产品 tabs/统计卡片）+ 源码契约断言
 * （权限门控/不可改判 409 文案/四态显示/抽屉组序/埋点/菜单注册双保险）。
 * renderToStaticMarkup 不跑 useEffect——数据态断言走源码契约（先例 ApiPatrolDiagnosisGaps.render.test）。
 */

// 可切换的权限态：默认全部允许（现有用例行为不变）；权限相关用例可临时改为 false 再恢复
const authState = vi.hoisted(() => ({ allowAll: true }))
vi.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => ({
    can: () => authState.allowAll,
    user: { id: 'u1', role: authState.allowAll ? 'admin' : 'viewer', username: 'tester' },
  }),
}))
vi.mock('../hooks/useAppMessage.js', () => ({
  useAppMessage: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
}))
vi.mock('../lib/apiClient.js', () => ({
  apiFetch: vi.fn(async () => ({
    items: [], total: 0, page: 1, pageSize: 20,
    stats: { total: 0, todayNew: 0, todayNewPriority: { high: 0, medium: 0, low: 0 }, statusTotal: { unassessed: 0, included: 0, ignored: 0, cleaned: 0, uncleanable: 0 }, byProduct: {}, todayNewByProduct: {}, pendingPriorityByProduct: {}, byPriorityStatus: {}, namedByPriority: {} },
    latestPushedAt: '',
  })),
}))

const contentModule = await import('../components/competitorDirty/CompetitorDirtyDataContent.jsx')
const Content = contentModule.default

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (rel) => fs.readFileSync(path.join(here, rel), 'utf-8')
const src = read('../components/competitorDirty/CompetitorDirtyDataContent.jsx')
const shellSrc = read('../components/AppShell.jsx')
const routerSrc = read('../router.jsx')
const mapSrc = read('../lib/usageModuleMap.js')

describe('CompetitorDirtyData 竞对·数据不一致清理', () => {
  it('真渲染冒烟：页头标题 + 产品四 tab + 统计六卡片（五态） + 管理按钮组（挂载不炸）', () => {
    const html = renderToStaticMarkup(React.createElement(Content))
    expect(html).toContain('竞对保障 · 数据不一致清理')
    // 产品 tabs（映射驱动 + 其他兜底）
    expect(html).toContain('虚拟私有云')
    expect(html).toContain('弹性公网IP')
    expect(html).toContain('云组网')
    expect(html).toContain('其他（未映射类型）')
    // 统计六卡片（12-09 五态流程：待评估/待清理/已清理/无法清理/不予清理）
    for (const label of ['总数', '待评估', '待清理', '已清理', '无法清理', '不予清理']) {
      expect(html).toContain(label)
    }
    // 管理按钮组（can=true 全显）
    expect(html).toContain('手动拉取')
    expect(html).toContain('关注的账号')
    expect(html).toContain('IMAP 配置')
    expect(html).toContain('提醒设置')
    expect(html).toContain('导入(备用)')
  })

  it('源码契约①权限门控（12-10 收紧）：评估/结果反馈=editRecord；拉取/导入/清空/重置=admin 专属；配置三弹窗=manageTags', () => {
    // 07 判据表 + 12-10 用户拍板：数据入口动作（拉取/导入/清空）与一键清空同款 admin 门控，其他角色不可见
    expect(src).toContain("can('editRecord')")
    expect(src).toContain("can('manageTags')")
    expect(src).toContain("user?.role === 'admin'")
    // 拉取/导入/清空 = admin 专属（canImport 已删——import 权限码不再消费）
    expect(src).not.toContain("can('import')")
    // 手动拉取/补拉/导入/清空四入口全部 isAdmin 门控（12-10 收紧；多行锚用标题行单行形态）
    expect(src).toContain('title="手动拉取当天的邮件？"')
    expect(src).toContain('导入(备用)</Button>')
    expect(src).toContain('一键清空')
    // 两段式操作锚（评估/结果都在抽屉处理区，12-09 拍板列表去操作）
    expect(src).toContain('onSubmit={doAssess}')
    expect(src).toContain('onSubmit={doResult}')
    expect(src).not.toContain('doFeedback(')
  })

  it('源码契约②两段式状态机（12-09）：assess 路由 + include 前置 + 必填校验 + admin reset 后门', () => {
    const serverSrc = read('../../server/routes/dirtyData.js')
    // 评估 → 结果串行：assess 路由存在且校验 ignore 必填
    expect(src).toContain('`/api/dirty-data/records/${record.id}/assess`')
    expect(serverSrc).toContain("decision !== 'include' && body.decision !== 'ignore'")
    expect(serverSrc).toContain('不予清理必须填写备注')
    // 结果段：uncleanable 必填 + 未评估拒绝
    expect(serverSrc).toContain('无法清理必须填写备注')
    expect(serverSrc).toContain('该记录尚未评估，请先在评估区提交「纳入清理」')
    // admin reset 后门保留
    expect(src).toContain("`/api/dirty-data/records/${record.id}/reset`")
  })

  it('源码契约③四态显示（12-09 收敛 + 12-10 更新）：值=是/否；-1=灰—（不涉及）；None=灰无数据；删除独立列；表头「是否为/是否使用/是否删除」带原始字段名', () => {
    expect(src).toContain('<Tag color="green">是</Tag>')
    expect(src).toContain('<Tag color="red">否</Tag>')
    expect(src).toContain('无数据</span>')
    // 「不适用」不再出现（12-09 渲染值收敛 + 12-10 注释/Tooltip 措辞统一为「不涉及」）
    expect(src).not.toContain('不适用')
    // 删除维度独立成列 + 三列联动（12-08/12-09 拍板⑤⑥）
    expect(src).toContain("renderDeletedState")
    expect(src).toContain('<Tag color="red">已删除</Tag>')
    expect(src).toContain('未删除</span>')
    expect(src).toContain("'是否删除（is_*_deleted）'")
    expect(src).toContain("renderDeletedState(v, { exists: r.exists })")
    expect(src).not.toContain("renderQuadState(v, { deleted: r.deleted })")
    // 表头标注原始字段（12-10 拍板：对齐工作台字面命名「是否为X」）
    expect(src).toContain("'是否为（is_*）'")
    expect(src).toContain("'是否使用（is_*_used）'")
    // 在用列联动（12-08 拍板③）：is_*=-1 时 used=0 是上游联动占位 → 在用格显示「—」、行过滤不算有值
    expect(src).toContain("renderQuadState(v, { exists: r.exists })")
    expect(src).toContain('联动占位')
    // 12-10 拍板：used 语义澄清句（「资源在用」字面解读被 445 行 463 格悖例证伪——是池级对账比对）
    expect(src).toContain('参与本池对账比对')
    expect(src).toContain('不是资源运行状态在用')
    // 四态渲染函数存在且被底层表消费
    expect(src).toContain('renderQuadState')
    // 21 底层清单 + neutron 三可用区 + 中文名单源（12-10 拍板）
    expect(src).toContain("'bcop_openstack'")
    expect(src).toContain("'zy_device'")
    expect(src).toContain('neutron_az_bell')
    expect(src).toContain("key: 'dedicatedconnection', label: '云专线'")
    expect(src).toContain("key: 'neutron_tianchi', label: 'Neutron·天池'")
    // 默认只显示有值行 + 开关（12-08 拍板去「底层」字样）
    expect(src).toContain('显示全部')
  })

  it('源码契约④抽屉五组（12-10 拍板合并）：①资源 ②巡检与稽核判定（合并原②③） ③账号 ④反馈 ⑤原始全量', () => {
    expect(src).toContain('① 资源信息')
    expect(src).toContain('② 巡检与稽核判定')
    expect(src).toContain('③ 账号与客户')
    expect(src).toContain('④ 处理反馈')
    expect(src).toContain('⑤ 原始字段全量')
    // 六组旧形态禁回潮（合并后组号收敛）
    expect(src).not.toContain('② 巡检与不一致原因')
    expect(src).not.toContain('③ 状态明细')
    expect(src).not.toContain('④ 账号与客户')
    // 规则提示 icon 仍在合并组标题行
    expect(src).toContain('InfoCircleOutlined')
    expect(src).toContain('UNDERLAY_RULE_TOOLTIP')
    expect(src).toContain('是否为=—（不涉及）时，是否使用/是否删除同显—')
    expect(src).toContain('「只显示有值」：隐藏五列均无有效值的底层')
    // 12-10 中文化：稽核两列标签 + reason 拆段 + 时间可读化
    expect(src).toContain("is_correct: '资源稽核是否正常'")
    expect(src).toContain("is_field_correct: '字段稽核是否正常'")
    expect(src).toContain('renderAuditState')
    expect(src).toContain('renderReason')
    expect(src).toContain('formatCheckTime')
    // reason 纯分号留空（12-10 拍板）
    expect(src).toContain("filter((s) => s !== '')")
    // op_name 移组③（12-10 拍板：语义属账号域）
    const grp1 = src.slice(src.indexOf('① 资源信息'), src.indexOf('② 巡检与稽核判定'))
    expect(grp1).not.toContain("'op_name'")
    const grp3 = src.slice(src.indexOf('③ 账号与客户'), src.indexOf('④ 处理反馈'))
    expect(grp3).toContain("'op_name'")
    // group 维持英文（12-10 拍板：值域无权威解释不中文化）
    expect(src).toContain("'group'")
    expect(src).not.toContain("group: '对账分组'")
    // 头部状态标签 + 复制全部（raw_json）
    expect(src).toContain('复制全部')
    expect(src).toContain('JSON.stringify(detail.raw, null, 2)')
  })

  it('源码契约⑤关注账号三组可维护（01:05 拍板）+ 优先级色 + 低组显式命中（12-12：取消兜底低）', () => {
    expect(src).toContain("'high'")
    expect(src).toContain("'medium'")
    expect(src).toContain("'low'")
    // 12-12 拍板：低组 hint 明示「只有列入低组才标低」，未列入任何组=未标记
    expect(src).toContain('只有列入低组的账号才标为低')
    expect(src).not.toContain('未列入高/中的账号兜底也是低')
    // 未标记行显示（null 不再兜底 PRIORITY_META.low）
    expect(src).toContain('未标记')
    // 高/中/低优先级色（列表色点同色语义）
    expect(src).toContain("high: { label: '高', color: '#d4380d' }")
    expect(src).toContain("medium: { label: '中', color: '#d48806' }")
  })

  it('源码契约⑥拉取/导入/提醒：手动拉取+补拉前一天(force) / base64 导入 / 发送测试', () => {
    expect(src).toContain('doFetch(false)')
    expect(src).toContain('doFetch(true)')
    expect(src).toContain('补拉前一天')
    expect(src).toContain('/api/dirty-data/email-ingestion/fetch')
    expect(src).toContain('/api/dirty-data/import')
    expect(src).toContain('/api/dirty-data/report-config/send-test')
  })

  it('源码契约⑦注册双保险：router 路由 + AppShell 导航 leaf + 上下 divider + 埋点三处', () => {
    expect(routerSrc).toContain("path: 'competitor-dirty'")
    expect(shellSrc).toContain("key: '/competitor-dirty'")
    expect(shellSrc).toContain("label: '竞对·数据不一致清理'")
    // 01:09 拍板：菜单项下方加 divider 与上方 API巡检组收口对称
    expect(shellSrc).toContain("divider-after-api-patrol")
    expect(shellSrc).toContain("divider-after-competitor-dirty")
    // 埋点三处（LABELS/RULES/GROUPS——11-21 纪律：漏登记=访问数据静默丢弃）
    expect(mapSrc).toContain("competitor_dirty: '竞对·数据不一致清理'")
    expect(mapSrc).toContain("{ prefix: '/competitor-dirty', module: 'competitor_dirty' }")
    expect(mapSrc).toContain("'competitor_dirty',")
  })

  it('源码契约⑧色彩一色一义（00:03 拍板）：无法清理=橙全站唯一；表内无红橙混排', () => {
    // STATUS_META：uncleanable=orange（唯一橙）
    expect(src).toContain("uncleanable: { label: '无法清理', color: 'orange' }")
    // 底层四态表只用绿/红/灰（无 orange——红橙不混排）
    expect(src).not.toContain('Tag color="orange"')
  })

  it('源码契约⑨三处 UI 拍板（21:27）：统计卡片一行 6 列 + ⑤组无状态行 + KV 值左对齐', () => {
    // 1. 统计卡片一行（lg 断点 6 列摆平，不留 5 列折行）
    expect(src).toContain('grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6')
    expect(src).not.toContain('lg:grid-cols-5')
    // 2. ⑤ 处理反馈组不渲染状态行（抽屉头部已有状态 Tag，组内冗余）
    expect(src).not.toContain("shrink-0 text-xs text-ink-500\">状态</span>")
    // 3. KV 值左对齐（键定宽 + 值紧跟，禁 justify-between 推值靠右；先例 FeedbackDrawer.jsx:2871）
    expect(src).toContain('w-32 shrink-0 text-xs text-ink-500')
    const kvBlock = src.slice(src.indexOf('function KV('), src.indexOf('function AssessZone'))
    expect(kvBlock).toContain('flex items-baseline gap-2 py-1')
    expect(kvBlock).not.toContain('justify-between')
  })

  it('源码契约⑩产品 tab 计数五态单源（21:42 修复）：sumProductStats 求和，禁旧键 pending 直读', () => {
    // 五态化后 byProduct 键 = unassessed/included/ignored/cleaned/uncleanable（服务端 433 行形态），
    // tab label 与统计卡片「总数」共用 sumProductStats；旧键 pending 直读恒 0（本 bug 根因）
    expect(src).toContain('sumProductStats(stats.byProduct[p])')
    expect(src).not.toContain('byProduct[p]?.pending')
  })

  it('源码契约⑪IMAP 掩码防回存（22:04 修复）：GET 脱敏回显不得覆盖真用户名落库', () => {
    // GET 回显 imapUser 带 *** 掩码 → 前端回填保存 → 掩码覆盖真值 → 454 登录失败（12-09 实证）；
    // 服务端保存时含 *** 视为未修改，保留原值
    const serverSrc = read('../../server/routes/dirtyData.js')
    expect(serverSrc).toContain("includes('***')")
    expect(serverSrc).toContain('掩码值防回存')
    // 链式导入（12-09）：同一份文件数据段 + 评估段一次进
    expect(src).toContain('/api/dirty-data/assess-import')
    expect(src).toContain('评估同步')
    // admin 一键清空（12-09 拍板：数据乱了重来）：danger + Popconfirm 强确认 + state 重置在服务端
    expect(src).toContain('/api/dirty-data/clear-all')
    expect(src).toContain('一键清空')
    expect(src).toContain('不可恢复')
    const clearRouteSrc = serverSrc.slice(serverSrc.indexOf('clear-all'))
    expect(clearRouteSrc).toContain('requireAdmin')
    expect(clearRouteSrc.slice(0, 200)).toContain('clearDirtyRecords')
  })

  it('源码契约⑫列表交互（12-10 拍板）：resid 完整显示 + 一键复制 icon；整行点击移除（入口收敛 resid）', () => {
    // resid 列：完整显示（无 ellipsis 截断）+ 复制 icon + 点击文字进详情
    expect(src).toContain("title: '资源 ID', dataIndex: 'resid', key: 'resid', width: 330")
    expect(src).toContain('copyResid')
    expect(src).toContain('复制资源 ID')
    expect(src).toContain("onClick={(e) => copyResid(e, v)}")
    expect(src).toContain('已复制资源 ID')
    // resid 列的截断形态禁回潮（ellipsis 会把 36 位 UUID 截成省略号）
    const residCol = src.slice(src.indexOf("'resid', key: 'resid'"), src.indexOf("'resname', key: 'resname'"))
    expect(residCol).not.toContain('ellipsis')
    // 整行点击移除（12-10 拍板）：onRow 点击 handler 与 pointer 手型禁回潮
    expect(src).not.toContain('onRow={(r) => ({')
    expect(src).not.toContain("cursor: 'pointer'")
    // scroll x 匹配实际列宽（65+95+70+100+330+150+200+215+170=1395；状态列 12-17 由 110 加宽到 170 容纳复现 Tag）
    expect(src).toContain('scroll={{ x: 1400 }}')
  })

  it('源码契约⑬reason 展示单源（12-10 排查修复）：列表列接 renderReason + 全角兼容，禁原样透传回潮', () => {
    // 根因：列表「原因」列曾用 render: (v) => v || '—' 原样透传——纯分号 ';' truthy 直接显示，
    // 拆段逻辑只接在详情抽屉。修复：列表列同样走 renderReason（纯分号→「—」，多段→「·」连接）。
    const reasonCol = src.slice(src.indexOf("dataIndex: 'reason'"), src.indexOf("'resname', key: 'resname'") > src.indexOf("dataIndex: 'reason'") ? src.indexOf("'resname', key: 'resname'") : src.length)
    expect(reasonCol).toContain('renderReason')
    // 纯透传形态禁回潮（旧 render: (v) => v || '—' 是 12-10 线上「;」直显根因）
    expect(src).not.toContain("dataIndex: 'reason', key: 'reason', width: 200, ellipsis: true, render: (v) => v || '—'")
    // 全角分号兼容（split 范围含 ；，防线上全角形态漏网）
    expect(src).toContain("split(/[;；]/)")
    // 拆段过滤仍在（纯分号留空显「—」12-10 拍板）
    expect(src).toContain("filter((s) => s !== '')")
  })

  it('源码契约⑭导出功能（12-10 拍板 a）：刷新后导出按钮 + 全量导出 + 下载落盘', () => {
    // 按钮在刷新 Tooltip 之后（DOM 顺序断言——拍板「按钮放在刷新后面」）
    const refreshIdx = src.indexOf('title="刷新列表"')
    const exportIdx = src.indexOf('title="导出当前产品数据')
    expect(refreshIdx).toBeGreaterThan(-1)
    expect(exportIdx).toBeGreaterThan(refreshIdx)
    expect(src).toContain('<DownloadOutlined />')
    expect(src).toContain('loading={exporting}')
    expect(src).toContain('onClick={doExport}')
    // 全量导出语义：请求带当前 tab 产品、忽略状态/搜索筛选（无 status/search 参数拼接）
    const exportBlock = src.slice(src.indexOf('const doExport'), src.indexOf('const doFetch'))
    expect(exportBlock).toContain("/api/dirty-data/export")
    expect(exportBlock).toContain("params.set('product', product)")
    expect(exportBlock).not.toContain('search_')
    expect(exportBlock).not.toContain("params.set('status'")
    // 下载落盘：blob + a.download + revoke
    expect(exportBlock).toContain('res.blob()')
    expect(exportBlock).toContain('a.download = filename')
    expect(exportBlock).toContain('URL.revokeObjectURL')
    expect(exportBlock).toContain('getStoredToken')
  })

  it('源码契约⑮关注账号过滤回显（12-12 拍板 A+回显）：拉取/导入提示语带过滤数与清单外账号数', () => {
    // 拉取提示：totalFiltered 回显 + filteredAccounts 名单长度
    const fetchBlock = src.slice(src.indexOf('const doFetch'), src.indexOf('const doImport'))
    expect(fetchBlock).toContain('data?.totalFiltered')
    expect(fetchBlock).toContain('关注账号过滤 ${data.totalFiltered} 条')
    expect(fetchBlock).toContain('data.filteredAccounts?.length || 0')
    // 导入提示：filtered 回显（doImport 在文件尾部，取到末尾）
    const importBlock = src.slice(src.indexOf('const doImport'))
    expect(importBlock).toContain('data?.filtered')
    expect(importBlock).toContain('关注账号过滤 ${data.filtered} 条')
    expect(importBlock).toContain('data.filteredAccounts?.length || 0')
  })

  it('源码契约⑯关注账号弹窗说明（12-12 方案 1）：清单外存量不可见 + 加回即恢复', () => {
    // 弹窗顶部说明文案：读视图过滤语义对用户可见（非静默隐藏）
    expect(src).toContain('清单外账号的记录不入库')
    expect(src).toContain('已入库的清单外记录不再显示，加回清单即恢复')
  })

  it('源码契约⑰产品映射（12-17）：按钮受 manageTags 门控——无权限用户真渲染时不出现「产品映射」', () => {
    // 真渲染一个无权限用户（can 恒 false），直接断言页面 HTML：比断言源码字符串更可靠
    const withPermission = renderToStaticMarkup(React.createElement(Content))
    expect(withPermission).toContain('产品映射')
    authState.allowAll = false
    try {
      const withoutPermission = renderToStaticMarkup(React.createElement(Content))
      expect(withoutPermission).not.toContain('产品映射')
      // 同款门控的「关注的账号」一并不出现（证明权限替身生效，而非渲染本身出了问题）
      expect(withoutPermission).not.toContain('关注的账号')
      // 产品 tab 对所有能进入页面的人可见（读权限即可，不受配置权限影响）
      expect(withoutPermission).toContain('虚拟私有云')
      expect(withoutPermission).toContain('其他（未映射类型）')
    } finally {
      authState.allowAll = true
    }
    // tab 清单单源：由 buildProductTabs(typeProductMap) 派生，旧的写死常量不得回潮
    expect(src).toContain('items={productTabs.map((p) => ({')
    expect(src).not.toContain('const PRODUCT_TABS = ')
  })

  it('源码契约⑱产品映射保存链路（12-17）：读 withUnmapped → 草稿 → POST 整表 → 回写 typeProductMap 并刷新', () => {
    const block = src.slice(src.indexOf('const openMap = async'), src.indexOf('const openImap = async'))
    expect(block.length).toBeGreaterThan(200)
    // 打开：带 withUnmapped=1 读取（获取实际出现但未归类的类型）
    expect(block).toContain("apiFetch('/api/dirty-data/type-product-map?withUnmapped=1')")
    expect(block).toContain('unmapped: true')
    // 归入产品 = 固定三项单选下拉（12-17 拍板）：不接受自由输入，旧的大小写/空白查重逻辑不得回潮
    // 保存预检：产品必须在固定三项内（isProductOption 定义在文件顶部，保存链路里调用）
    expect(block).toContain('isProductOption(productName)')
    expect(block).not.toContain('productNameKey')
    expect(block).not.toContain('只差大小写或首尾空白')
    // 弹窗产品列：选项来自固定枚举，不得回潮成可输入的 tags 模式或从草稿动态拼选项
    expect(src).toContain('options={PRODUCT_OPTIONS}')
    expect(src).not.toContain('mode="tags"')
    expect(src).not.toContain('placeholder="选择或输入产品名"')
    // 保存：POST 整表 → 用服务端返回值回写 → 刷新列表与统计
    expect(block).toContain("apiFetch('/api/dirty-data/type-product-map', { method: 'POST'")
    expect(block).toContain('setTypeProductMap(saved)')
    expect(block).toContain('refreshAll()')
  })

  it('复现警示真渲染（12-17 拍板）：recurring=1 → 红色「复现」Tag；recurring=0/缺省 → 不渲染（标签与状态正交）', () => {
    const { renderRecurringTag } = /** @type {any} */ (contentModule)
    expect(typeof renderRecurringTag).toBe('function')
    // 正例：红色 Tag + 次数与最近时间进 Tooltip
    const hit = renderToStaticMarkup(React.createElement(renderRecurringTag, { recurring: 1, recurring_count: 3, recurring_last_seen_at: '2025-12-17T09:30:00.000Z' }))
    expect(hit).toContain('复现')
    expect(hit).toContain('ant-tag-red')
    // 反例：无警示（0 / 缺省 / 字符串 '0'）一律渲染为空，不给已清理行凭空加标签
    expect(renderToStaticMarkup(React.createElement(renderRecurringTag, { recurring: 0 }))).toBe('')
    expect(renderToStaticMarkup(React.createElement(renderRecurringTag, {}))).toBe('')
    expect(renderToStaticMarkup(React.createElement(renderRecurringTag, { recurring: '0' }))).toBe('')
    // 无效输入不炸（列表行字段缺失时的防御）
    expect(renderToStaticMarkup(React.createElement(renderRecurringTag, null))).toBe('')
  })

  it('「最近复现」显示数据日期（12-17 拍板）：纯日期串原样显示不带时刻；旧 ISO 拉取时刻只读兼容转本地日期', () => {
    const { formatRecurringSeenDay } = /** @type {any} */ (contentModule)
    expect(typeof formatRecurringSeenDay).toBe('function')
    // 新规则：字段就是 YYYY-MM-DD 日历日——原样显示，绝不带出 08:00:00 之类的时刻
    expect(formatRecurringSeenDay('2026-12-18')).toBe('2026-12-18')
    expect(formatRecurringSeenDay(' 2026-12-18 ')).toBe('2026-12-18')
    // 旧规则遗留：拉取时刻 ISO → 转本地日期（只读兼容，存量数据不用迁移）
    expect(formatRecurringSeenDay('2025-12-17T09:30:00.000Z')).toBe('2025-12-17')
    // 空 / 坏值 → 空串（调用方显示「—」，不造假）
    expect(formatRecurringSeenDay('')).toBe('')
    expect(formatRecurringSeenDay(undefined)).toBe('')
    expect(formatRecurringSeenDay('not-a-date')).toBe('')
    // Tooltip / 抽屉两处都接格式化后的数据日期（antd Tooltip 内容悬停才挂载，renderToStaticMarkup 不输出 title——走源码契约）
    expect(src).toContain('最近数据日期 ${formatRecurringSeenDay(r.recurring_last_seen_at)')
    expect(src).toContain('最近复现（数据日期）：{formatRecurringSeenDay(detail.recurring_last_seen_at)')
    // 纯日期串直送时间格式化工具的旧形态禁回潮（会带出 08:00:00 时刻，负时区还会滑到前一天）
    expect(src).not.toContain('formatLocalDateTimeSec(r.recurring_last_seen_at)')
    expect(src).not.toContain('formatLocalDateTimeSec(detail.recurring_last_seen_at)')
  })

  it('复现警示源码契约（12-17）：确认已清理走 confirm-cleaned + editRecord 门控 + 仅看复现深链 + 警示条与状态列', () => {
    // 「确认已清理」= 复现警示唯一清除出口；只清标签不动状态（D2）
    expect(src).toContain("`/api/dirty-data/records/${record.id}/confirm-cleaned`")
    expect(src).toContain('const doConfirmCleaned = (record) => {')
    // 列表入口受 editRecord 门控（与评估/结果反馈同款）且仅对带警示的行显示
    // 切片终点=状态列内独有的重置 Popconfirm 标题（fixed: 'right' 与 title 同行，作终点会切掉 render 段）
    const statusCol = src.slice(src.indexOf("title: '状态', key: 'status'"), src.indexOf("重置为待评估？（清空评估与结果反馈）"))
    expect(statusCol).toContain('{renderRecurringTag(r)}')
    expect(statusCol).toContain('{canEdit && Number(r.recurring) === 1 && (')
    expect(statusCol).toContain('doConfirmCleaned(r)')
    // 「仅看复现」= 状态筛选之外的正交维度：URL 深链 recurring=1 可直达，列表请求透传
    expect(src).toContain("useState(() => urlQuery?.get('recurring') === '1')")
    expect(src).toContain("if (recurringOnly) params.set('recurring', '1')")
    // 统计卡片上方的警示条：有复现才显示，点击进入「已清理 + 仅看复现」
    expect(src).toContain('<span className="font-semibold">⚠ 已清理记录复现 {recurringCount} 条</span>')
    expect(src).toContain("setStatus('cleaned'); setRecurringOnly(true); setPage(1)")
    // 复现数与邮件警示块、服务端 stats 同源（全部 tab 取 recurringTotal，产品 tab 取分产品聚合）
    expect(src).toContain("product === '全部' ? stats.recurringTotal || 0 : stats.recurringByProduct?.[product] || 0")
    // 拉取/导入有复现时升格为 warning 提醒（8 秒）
    expect(src).toContain('if (data?.totalRecurring > 0) message.warning(base, 8)')
    expect(src).toContain('if (data?.recurring > 0) message.warning(importMsg, 8)')
  })

  it('页头双时间源码契约（12-17 拍板）：最近拉取 + 最近新增记录并列，旧文案「最新数据时间」不得回潮', () => {
    // 旧口径「最新数据时间」= MAX(pushed_at)，只在新记录入库时变化 → 「拉取正常但无新增」被误读为「数据停在几天前」
    expect(src).not.toContain('最新数据时间：')
    // 接口透出 lastFetchAt / lastFetchResult，页面在 stats 同批请求里接住
    expect(src).toContain('setLastFetch(data?.lastFetchAt ? { at: data.lastFetchAt, result: data?.lastFetchResult || \'\' } : null)')
    // 页头两项并列：「最近拉取」在前（状态为空时显式占位 —），「最近新增记录」在后
    expect(src).toContain("'最近拉取：— · '")
    expect(src).toContain("最近新增记录：{latestPushedAt ? formatLocalDateTimeSec(latestPushedAt) || latestPushedAt : '—'}")
    // 「部分邮件处理失败」须随拉取时间一并显示，否则时间照常更新会被误读为一切正常
    expect(src).toContain("lastFetch.result === 'partial' ? '（上次结果：部分邮件处理失败）' : ''")
    // 有拉取记录但还没有任何记录时，页头不能退回「暂无数据」而吞掉拉取时间
    expect(src).toContain('{latestPushedAt || lastFetch?.at')
  })
})

describe('buildProductTabs（产品 tab 清单由服务端映射表驱动）', () => {
  const { buildProductTabs } = /** @type {any} */ (contentModule)
  it('映射表未加载/为空 → 回退默认三产品 + 其他（不得退化成只剩「其他」）', () => {
    const fallback = ['虚拟私有云', '弹性公网IP', '云组网', '其他']
    expect(buildProductTabs(null)).toEqual(fallback)
    expect(buildProductTabs(undefined)).toEqual(fallback)
    expect(buildProductTabs({})).toEqual(fallback)
    // 产品名全是空白 = 无有效产品，同样回退
    expect(buildProductTabs({ a: '  ', b: '' })).toEqual(fallback)
  })

  it('既有三产品保持固定顺序；新产品按首次出现追加；「其他」恒在最后', () => {
    expect(buildProductTabs({ 专线: '云组网', 安全组: '虚拟私有云', 共享带宽: '弹性公网IP' }))
      .toEqual(['虚拟私有云', '弹性公网IP', '云组网', '其他'])
    expect(buildProductTabs({ 安全组: '虚拟私有云', 云盘: '云主机', 专线: '云组网' }))
      .toEqual(['虚拟私有云', '云组网', '云主机', '其他'])
    // 多个新产品：按映射表里首次出现的顺序
    expect(buildProductTabs({ a: '新产品乙', b: '新产品甲' }))
      .toEqual(['新产品乙', '新产品甲', '其他'])
  })

  it('产品在映射表里消失 → tab 随之消失（不保留空壳 tab）；首尾空白自动去除', () => {
    expect(buildProductTabs({ 安全组: '虚拟私有云', 共享带宽: '弹性公网IP' }))
      .toEqual(['虚拟私有云', '弹性公网IP', '其他'])
    expect(buildProductTabs({ a: ' 云主机 ' })).toEqual(['云主机', '其他'])
  })
})
