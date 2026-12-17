import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Drawer, Empty, Form, Input, Modal, Popconfirm, Radio, Select, Space, Switch, Table, Tabs, Tag, Tooltip, Typography } from 'antd'
import { CopyOutlined, DownloadOutlined, InfoCircleOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons'
import { useAppMessage } from '../../hooks/useAppMessage.js'
import { useAuth } from '../../context/AuthContext.jsx'
import { apiFetch, getStoredToken } from '../../lib/apiClient.js'
import { copyTextToClipboard } from '../../lib/clipboard.js'
import { formatLocalDate, formatLocalDateTimeSec } from '../../lib/dateTimeDisplay.js'
import DirtyCompositeFilter from './DirtyCompositeFilter.jsx'
import FieldLabel from '../FieldLabel.jsx'
import { paginationShowTotal } from '../../lib/paginationTotal.js'

/**
 * 竞对保障 · 数据不一致清理（docs/DESIGN-竞对保障数据不一致清理.md）。
 *
 * 结构：页头（标题+双时间「最近拉取/最近新增记录」+操作按钮组）→ 产品 Tabs（映射驱动）→ 统计卡片×5（点击联动状态筛选）
 *   → 列表（优先级色点 | 资源池 | group | type | resid | resname | reason | 账号 | 操作）→ 详情抽屉（六组+四态）。
 *
 * 权限（07 判据表）：处理反馈=editRecord（can 门控三操作按钮）；拉取/配置=manageTags；
 *   导入备用通道=import；admin reset 后门=前端按 role==='admin' 显示（后端 requireAdmin 硬门控）。
 *
 * 色彩一色一义（00:03 拍板）：橙=无法清理（全站唯一保留）；红=缺失/已删除（抽屉四态）；
 *   绿=已清理/存在；灰=不予处理/不涉及。
 */

/** 处理状态展示（列表状态列 + 抽屉头部标签同色语义；12-09 五态流程重设计）。
 * pending 按评估段投影：未评估=待评估（蓝）、assess_decision=include=待清理（青）；
 * 三终态不变。renderDirtyStatusTag 是列表/抽屉共用渲染单源。 */
const STATUS_META = {
  pending: { label: '待处理', color: '' },
  unassessed: { label: '待评估', color: 'blue' },
  included: { label: '待清理', color: 'processing' },
  ignored: { label: '不予清理', color: 'default' },
  cleaned: { label: '已清理', color: 'green' },
  uncleanable: { label: '无法清理', color: 'orange' },
}

/** 记录 → 五态业务码（status + assess_decision 联合投影）。 */
function dirtyPhase(r) {
  const s = String(r?.status || 'pending')
  if (s !== 'pending') return s
  return r?.assess_decision === 'include' ? 'included' : 'unassessed'
}

function renderDirtyStatusTag(r) {
  const meta = STATUS_META[dirtyPhase(r)] || STATUS_META.unassessed
  return <Tag color={meta.color}>{meta.label}</Tag>
}

/** 「最近复现」显示（12-17 拍板：显示数据日期）。新规则下字段即 YYYY-MM-DD 日历日——原样显示，
 * 不经 new Date()（纯日期串会被解析成 UTC 零点，负时区会滑到前一天；dateTimeDisplay 头注释也写明
 * 它面向时间戳、不面向本地日期语义字段）。旧规则下是拉取时刻 ISO——只读兼容，转成本地日期。
 * @param {string} v
 */
export function formatRecurringSeenDay(v) {
  const s = String(v || '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  return formatLocalDate(v)
}

/** 复现警示 Tag（12-17 拍板）：recurring=1 才渲染；红色=异常警示（一色一义：不新增颜色语义）。
 * 导出供渲染测试真渲染（renderToStaticMarkup 断言数据态——比源码字符串契约更贴近真实输出）。
 * @param {{ recurring?: number, recurring_count?: number, recurring_last_seen_at?: string }} r */
export function renderRecurringTag(r) {
  if (Number(r?.recurring) !== 1) return null
  return (
    <Tooltip title={`已清理后又在巡检结果中出现（${r.recurring_count || 0} 天），最近数据日期 ${formatRecurringSeenDay(r.recurring_last_seen_at) || '—'}；疑似清理不彻底`}>
      <Tag color="red" className="!mr-0">复现</Tag>
    </Tooltip>
  )
}

const PRIORITY_META = {
  high: { label: '高', color: '#d4380d' },
  medium: { label: '中', color: '#d48806' },
  low: { label: '低', color: '#4e5969' },
}

/** 21 底层清单（设计 §4.4 组3；neutron 三底层带可用区列）。12-10 拍板：附中文显示名——
 * 依据平台A 18 字段清单对照（「是否为BCoP OpenStack」等）+ 厂商后缀规律（bell=贝尔/tianchi=天池/ruijie=锐捷）；
 * dedicatedconnection=云专线（项目拍板 + VPC_hed3 会话双印证）；tr/zy_device 无对照依据，保留原文（如实标注）。 */
const UNDERLAYS = [
  { key: 'bcop_openstack', label: 'BCoP OpenStack' },
  { key: 'sc_core', label: 'SC Core' },
  { key: 'sc_core_bell', label: 'SC Core·贝尔' },
  { key: 'sc_core_tianchi', label: 'SC Core·天池' },
  { key: 'sc_ns', label: 'SC NS' },
  { key: 'sc_ns_bell', label: 'SC NS·贝尔' },
  { key: 'sc_ns_tianchi', label: 'SC NS·天池' },
  { key: 'sc_acc', label: 'SC ACC' },
  { key: 'sc_fcc', label: 'SC FCC' },
  { key: 'sc_fcc_bell', label: 'SC FCC·贝尔' },
  { key: 'sc_fcc_nat', label: 'SC FCC·NAT' },
  { key: 'neutron_bell', label: 'Neutron·贝尔' },
  { key: 'neutron_ruijie', label: 'Neutron·锐捷' },
  { key: 'neutron_tianchi', label: 'Neutron·天池' },
  { key: 'nat', label: 'NAT' },
  { key: 'nfv', label: 'NFV' },
  { key: 'nfv_vpn', label: 'NFV·VPN' },
  { key: 'dedicatedconnection', label: '云专线' },
  { key: 'tr', label: 'TR' },
  { key: 'customer', label: '客户' },
  { key: 'zy_device', label: 'ZY 设备' },
]
const UNDERLAY_KEYS = UNDERLAYS.map((u) => u.key)
const UNDERLAY_LABELS = Object.fromEntries(UNDERLAYS.map((u) => [u.key, u.label]))
const UNDERLAY_AZ = { neutron_bell: 'neutron_az_bell', neutron_ruijie: 'neutron_az_ruijie', neutron_tianchi: 'neutron_az_tianchi' }

/**
 * 产品 tab 清单（12-17：由服务端映射表驱动，替代原写死的 4 项）。
 * 顺序 = 既有三产品的固定顺序在前（保持使用习惯）→ 映射表里新出现的产品按首次出现追加 → 「其他」兜底恒在最后。
 * 映射表为空（接口未返回/失败）时回退到默认三产品，保证 tab 栏不为空。
 * @param {Record<string, string> | null | undefined} typeProductMap 服务端 { 资源类型: 产品 }
 */
const DEFAULT_PRODUCT_ORDER = ['虚拟私有云', '弹性公网IP', '云组网']
export function buildProductTabs(typeProductMap) {
  const present = new Set(Object.values(typeProductMap || {}).map((p) => String(p ?? '').trim()).filter(Boolean))
  // 映射表为空（接口未返回 / 请求失败 / 尚未加载）→ 默认三产品，保证 tab 栏不退化成只剩「其他」
  if (present.size === 0) return [...DEFAULT_PRODUCT_ORDER, '其他']
  const ordered = DEFAULT_PRODUCT_ORDER.filter((p) => present.has(p))
  for (const product of present) {
    if (!ordered.includes(product)) ordered.push(product)
  }
  return [...ordered, '其他']
}

/**
 * 产品映射可选产品（12-17 拍板）：固定三项下拉，不可自由输入——归入产品是单选，每个资源类型只归一个产品。
 * 选项与 tab 默认顺序共用一份；「其他」是未映射兜底页签，不在可选范围内。
 */
const PRODUCT_OPTIONS = DEFAULT_PRODUCT_ORDER.map((name) => ({ value: name, label: name }))
/** 产品名是否在固定可选范围内（与服务端 validateDirtyTypeProductMap 同规则）。 */
function isProductOption(name) {
  return DEFAULT_PRODUCT_ORDER.includes(String(name ?? '').trim())
}

/**
 * 状态明细显示规则（12-09 全量实证 234 行 × 21 底层后定稿）——Tooltip 展示真源。
 * 排序 = 页面列序。联动两句（存在为—时在用/删除同显—）均有数据实证：
 * exists=-1 → used 恒 0（3931 格）、deleted 恒空（3931 格）。
 */
const UNDERLAY_RULE_TOOLTIP = (
  <div className="leading-6">
    <div>是否为（is_*）：1→<Tag color="green">是</Tag>；0→<Tag color="red">否</Tag>；-1→—（不涉及）；空→无数据</div>
    <div>是否使用（is_*_used）：1→<Tag color="green">是</Tag>；0→<Tag color="red">否</Tag>；空→无数据</div>
    <div>注：此「使用」指该底座系统是否参与本池对账比对（池级部署），不是资源运行状态在用——「是否为=否」与「是否使用=是」可同现（该底座参与了比对、但其中查无此资源；445 行 463 格实证）。</div>
    <div>是否删除（is_*_deleted）：1→<Tag color="red">已删除</Tag>；0→未删除；-1→—（不涉及）；空→无数据</div>
    <div>是否为=—（不涉及）时，是否使用/是否删除同显—（上游联动，两批 445 行实证零例外）</div>
    <div>稽核判定：资源稽核是否正常（is_correct）=资源级整体一致性；字段稽核是否正常（is_field_correct）=字段级逐项比对；空→无数据（老数据未判定）</div>
    <div>「只显示有值」：隐藏五列均无有效值的底层</div>
  </div>
)

/**
 * 四态值渲染（12-09 拍板收敛）：1=绿 pill「是」；0=红 pill「否」；-1=浅灰「—」（结构性
 * 不涉及——该底层对此资源类型不参与判定，如 sc_core 全批恒 -1，无信息量不写文字）；
 * None/空=浅灰「无数据」（上游留空未给判定——真正需要文字标注的形态）。
 * 在用列联动（12-08 拍板③）：is_*=-1 时 used 恒为 0（样例 3931 处实证联动）——在用格显「—」。
 * @param {number | string | null | undefined} value
 * @param {{ exists?: number | string | null | undefined }} ctx
 */
function renderQuadState(value, ctx = {}) {
  const num = (x) => (x === null || x === undefined || x === '' ? null : Number(x))
  const v = num(value)
  if (v === 1) return <Tag color="green">是</Tag>
  if (v === 0) {
    if (ctx.exists !== undefined && num(ctx.exists) === -1) return <span className="text-ink-400">—</span>
    return <Tag color="red">否</Tag>
  }
  if (v === -1) return <span className="text-ink-400">—</span>
  return <span className="text-ink-400">无数据</span> // null/undefined/空
}

/**
 * 删除列独立渲染（12-09 拍板）：1=红「已删除」/ 0=灰「未删除」/ -1=灰「—」（删除维度不涉及，
 * 如 bcop exists=0 行 deleted 恒 -1——不涉及与未删判定以 -1 表达）/ None=灰「无数据」
 * （exists=1 行 deleted 有留空 400 格，真实可达形态，如实标注）；
 * 存在=-1 行删除格联动显「—」（样例实证 is=-1 时 deleted 恒 None 是结构性留空，与在用列对称）。
 * @param {number | string | null | undefined} value
 * @param {{ exists?: number | string | null | undefined }} ctx
 */
function renderDeletedState(value, ctx = {}) {
  const num = (x) => (x === null || x === undefined || x === '' ? null : Number(x))
  if (ctx.exists !== undefined && num(ctx.exists) === -1) return <span className="text-ink-400">—</span>
  const v = num(value)
  if (v === 1) return <Tag color="red">已删除</Tag>
  if (v === 0) return <span className="text-ink-400">未删除</span>
  if (v === -1) return <span className="text-ink-400">—</span>
  return <span className="text-ink-400">无数据</span>
}

/**
 * 稽核判定三态渲染（12-10 拍板）：is_correct（资源级整体一致性）/ is_field_correct（字段级逐项比对）。
 * 1→绿「是」/ 0→红「否」/ -1→灰「—（不涉及）」/ 空→灰「无数据」——与底层表四态同套枚举（用户口径：结果也是是/否/不涉及）。
 * 依据：VPC_hed3 会话实例验证（is_correct=0 但 is_field_correct=1 = 字段一致、结构层不一致）。
 * @param {number | string | null | undefined} value
 */
function renderAuditState(value) {
  const num = (x) => (x === null || x === undefined || x === '' ? null : Number(x))
  const v = num(value)
  if (v === 1) return <Tag color="green">是</Tag>
  if (v === 0) return <Tag color="red">否</Tag>
  if (v === -1) return <span className="text-ink-400">—</span>
  return <span className="text-ink-400">无数据</span>
}

/**
 * reason 分号拆段展示（12-10 拍板）：判定原因码以分号分隔（VPC_hed3 会话实证），
 * 非空段逐段展示（445 行大量「evn_beier_resource不一致;;;」形态）；纯分号/全空 → 留空显示「—」。
 * @param {string | null | undefined} value
 */
function renderReason(value) {
  const raw = value === null || value === undefined ? '' : String(value)
  const parts = raw.split(/[;；]/).map((s) => s.trim()).filter((s) => s !== '')
  if (parts.length === 0) return <span className="text-ink-400">—</span>
  if (parts.length === 1) return <span>{parts[0]}</span>
  return (
    <span>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 ? <span className="mx-1 text-ink-300">·</span> : null}
          {p}
        </span>
      ))}
    </span>
  )
}

/**
 * 巡检时间列可读化（12-10 拍板）：xlsx 导出的 Excel 序列数（如 46362.15125 ≈ 2026-12-06 15:38）
 * 换算为可读日期。VPC_hed3 会话输入里 check_time 原始形态为可读字符串（"2026-12-08 4:55:09"），
 * 序列数是导出转换产物——换算零语义风险。非序列数形态（已可读字符串/空）原样返回。
 * @param {number | string | null | undefined} value
 * @param {{ withTime?: boolean }} opts
 */
function formatCheckTime(value, opts = {}) {
  if (value === null || value === undefined || value === '') return '—'
  const num = Number(value)
  // Excel 序列数判定：1900 日期系统下 2020 年后 ≈ 44000~60000；非数字或小值原样显示
  if (!Number.isFinite(num) || num < 40000 || num > 80000) return String(value)
  const ms = Math.round((num - 25569) * 86400000) // 25569 = 1970-01-01 的 Excel 序列数
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return String(value)
  const pad = (n) => String(n).padStart(2, '0')
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  if (!opts.withTime) return date
  return `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
}

/**
 * KV 标签中文化单源（12-10 拍板）：键 = 原始英文字段名（可追溯兜底），值 = 中文显示名。
 * 依据：平台A 18 字段清单对照（◎）+ 两批 445 行/明细表 28583 行实证（△）+ VPC_hed3 会话实例验证。
 * group 维持英文（值域 0/2 无权威解释，12-10 用户拍板）；未映射键原样显示。
 */
const FIELD_LABELS = {
  // ① 资源信息
  pool_name: '资源池', pool_id: '资源池 ID', region: '资源池层级',
  type: '资源类型', resname: '资源名称', resid: '资源 ID',
  main_type: '主资源类型', main_resid: '主资源 ID',
  parent_type: '父资源类型', parent_resid: '父资源 ID',
  // ② 巡检与稽核判定
  is_correct: '资源稽核是否正常', is_field_correct: '字段稽核是否正常',
  reason: '不一致原因', extra: '附加信息',
  check_time: '巡检时间', check_date: '巡检日期', min_check_date: '首次发现日期',
  // ③ 账号与客户（op_name 从组①移入，12-10 拍板——语义属账号域，VPC_hed3 会话：订购/开通操作者）
  user_name: '账号名称', user_id: '用户 ID', op_name: '操作账号名',
  customer_name: '客户名称', customer_id: '客户 ID', customer_level: '客户级别',
  cust_tag: '客户标签', user_mark: '用户标记', is_user_deleted: '用户是否删除',
  user_create_time: '用户创建时间', user_modify_time: '用户修改时间', tenant_id: '租户 ID',
}

/** 组①/②/③ 的键值行渲染：键显中文名（FIELD_LABELS 单源），值左对齐（21:30 拍板）。
 * ①②④ 统一左对齐：键定宽 + 值紧跟，先例 FeedbackDrawer.jsx:2871。英文键原样保留在组⑤ 原始 JSON。 */
function KV({ k, raw }) {
  const v = raw?.[k]
  const text = v === null || v === undefined || v === '' ? '—' : String(v)
  return (
    <div className="flex items-baseline gap-2 py-1">
      <span className="w-32 shrink-0 text-xs text-ink-500">{FIELD_LABELS[k] || k}</span>
      <span className="min-w-0 flex-1 break-all text-xs text-ink-700">{text}</span>
    </div>
  )
}

/** 评估区（12-09 拍板）：单选纳入/不予清理 + 备注；默认选纳入 + 预填授权文案。
 * ignore 必填用红 * + placeholder + 提交校验表达；切单选联动备注框。 */
const ASSESS_INCLUDE_DEFAULT_NOTE = '需要清理，需要账号负责人授权。'

function AssessZone({ record, onSubmit }) {
  const [decision, setDecision] = useState('include')
  const [note, setNote] = useState(ASSESS_INCLUDE_DEFAULT_NOTE)
  const [submitting, setSubmitting] = useState(false)
  const handleSelect = (v) => {
    setDecision(v)
    setNote(v === 'include' ? ASSESS_INCLUDE_DEFAULT_NOTE : '')
  }
  const submit = async () => {
    if (decision === 'ignore' && !note.trim()) return
    setSubmitting(true)
    const ok = await onSubmit(record, decision, note.trim())
    setSubmitting(false)
    if (!ok && decision === 'ignore') setNote('')
  }
  return (
    <div className="mt-3 rounded-lg bg-blue-50 p-3">
      <div className="text-sm font-medium">评估</div>
      <div className="mt-2">
        <Radio.Group value={decision} onChange={(e) => handleSelect(e.target.value)}>
          <Radio value="include">纳入清理</Radio>
          <Radio value="ignore">
            不予清理{decision === 'ignore' ? <span className="ml-0.5 text-red-500">*</span> : null}
          </Radio>
        </Radio.Group>
      </div>
      <div className="mt-2">
        <FieldLabel required={decision === 'ignore'}>备注</FieldLabel>
        <Input.TextArea
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={decision === 'ignore' ? '请输入不清理的原因' : ''}
        />
      </div>
      <Button type="primary" className="!mt-3" loading={submitting} disabled={decision === 'ignore' && !note.trim()} onClick={submit}>
        提交评估
      </Button>
    </div>
  )
}

/** 结果反馈区（12-09 拍板）：仅评估纳入后可见；单选已清理/无法清理 + 备注。
 * cleaned 预填「已完成清理」可改；uncleanable 必填。 */
function ResultZone({ record, onSubmit }) {
  const [status, setStatus] = useState('cleaned')
  const [note, setNote] = useState('已完成清理')
  const [submitting, setSubmitting] = useState(false)
  const handleSelect = (v) => {
    setStatus(v)
    setNote(v === 'cleaned' ? '已完成清理' : '')
  }
  const submit = async () => {
    if (status === 'uncleanable' && !note.trim()) return
    setSubmitting(true)
    const ok = await onSubmit(record, status, note.trim())
    setSubmitting(false)
    if (!ok && status === 'uncleanable') setNote('')
  }
  return (
    <div className="mt-3 rounded-lg bg-blue-50 p-3">
      <div className="text-sm font-medium">清理结果反馈</div>
      <div className="mt-2">
        <Radio.Group value={status} onChange={(e) => handleSelect(e.target.value)}>
          <Radio value="cleaned">已清理</Radio>
          <Radio value="uncleanable">
            无法清理{status === 'uncleanable' ? <span className="ml-0.5 text-red-500">*</span> : null}
          </Radio>
        </Radio.Group>
      </div>
      <div className="mt-2">
        <FieldLabel required={status === 'uncleanable'}>备注</FieldLabel>
        <Input.TextArea
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={status === 'uncleanable' ? '请输入无法清理的原因' : ''}
        />
      </div>
      <Button type="primary" className="!mt-3" loading={submitting} disabled={status === 'uncleanable' && !note.trim()} onClick={submit}>
        反馈结果
      </Button>
    </div>
  )
}

export default function CompetitorDirtyDataContent() {
  const message = useAppMessage()
  const { can, user } = useAuth()
  const canEdit = can('editRecord')
  const canManage = can('manageTags')
  const isAdmin = user?.role === 'admin'

  // 数据态
  const [loading, setLoading] = useState(false)
  const [records, setRecords] = useState([])
  const [total, setTotal] = useState(0)
  const [stats, setStats] = useState(null)
  const [latestPushedAt, setLatestPushedAt] = useState('')
  // 页头双时间（12-17 拍板）：最近一次拉取正常跑完的时间 + 该次结果（本模块只写 'ok' | 'partial'；
  // 拉取整体失败时异常上抛、状态不写入，故此时间停留在上一次跑完的时刻）。
  // 与 latestPushedAt（最近新增记录入库时间）并列——只看后者会把「拉取正常但无新增」误读成「数据停在几天前」。
  const [lastFetch, setLastFetch] = useState(null)

  // 筛选态
  const urlQuery = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null
  const [product, setProduct] = useState('虚拟私有云')
  const [status, setStatus] = useState(() => {
    // 邮件 digest 深链（12-09）：?status=unassessed|included|ignored|cleaned|uncleanable
    const s = urlQuery?.get('status') || ''
    return ['unassessed', 'included', 'ignored', 'cleaned', 'uncleanable'].includes(s) ? s : ''
  }) // 空=全部
  const [search, setSearch] = useState(/** @type {Record<string, string>} */ ({}))
  // 复现筛选（12-17）：?recurring=1 深链（提醒邮件「已清理且复现」直达清单）；空=全部
  const [recurringOnly, setRecurringOnly] = useState(() => urlQuery?.get('recurring') === '1')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  // 深链优先级（?priority=high|medium）——与 status 组合直达 digest 清单
  const [priorityFromUrl] = useState(() => {
    const p = urlQuery?.get('priority') || ''
    return ['high', 'medium'].includes(p) ? p : ''
  })

  // 抽屉/弹窗
  const [detailId, setDetailId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [showAllUnderlays, setShowAllUnderlays] = useState(false)
  const [fetching, setFetching] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [watchedOpen, setWatchedOpen] = useState(false)
  const [imapOpen, setImapOpen] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [clearing, setClearing] = useState(false)

  // 弹窗表单态
  const [watched, setWatched] = useState({ high: [], medium: [], low: [] })
  const [watchedInput, setWatchedInput] = useState({ high: '', medium: '', low: '' })
  const [imapForm] = Form.useForm()
  const [reportForm] = Form.useForm()
  const [mailGroups, setMailGroups] = useState([])
  const [mailChannels, setMailChannels] = useState([])
  // 类型→产品映射（12-17：tab 随服务端映射表变化；弹窗态 = 编辑中的草稿，保存成功才提交）
  const [typeProductMap, setTypeProductMap] = useState(/** @type {Record<string, string> | null} */ (null))
  const [mapOpen, setMapOpen] = useState(false)
  const [mapSaving, setMapSaving] = useState(false)
  /** 弹窗草稿行：type=资源类型；product=归属产品（空串=尚未选择）；unmapped=来自清单数据里未归类的类型（类型名不可改） */
  const [mapDraft, setMapDraft] = useState(/** @type {Array<{ type: string, product: string, unmapped: boolean }>} */ ([]))

  const loadList = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams({ product, page: String(page), pageSize: String(pageSize) })
      if (status) params.set('status', status)
      if (recurringOnly) params.set('recurring', '1')
      // 复合搜索 → 后端 LIKE 模糊匹配（12-08 拍板）
      if (search.priority || priorityFromUrl) params.set('priority', search.priority || priorityFromUrl)
      if (search.type) params.set('search_type', search.type)
      if (search.resid) params.set('search_resid', search.resid)
      if (search.userName) params.set('search_user_name', search.userName)
      const data = await apiFetch(`/api/dirty-data/records?${params.toString()}`)
      setRecords(data?.items || [])
      setTotal(data?.total || 0)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载列表失败')
    } finally {
      setLoading(false)
    }
  }, [product, status, recurringOnly, search, page, pageSize, priorityFromUrl, message])

  const loadStats = useCallback(async () => {
    try {
      // stats 与映射表同批拉取：tab 清单与 tab 上的计数必须出自同一份服务端映射表
      const [data, map] = await Promise.all([
        apiFetch('/api/dirty-data/stats'),
        apiFetch('/api/dirty-data/type-product-map').catch(() => null),
      ])
      setStats(data?.stats || null)
      setLatestPushedAt(data?.latestPushedAt || '')
      setLastFetch(data?.lastFetchAt ? { at: data.lastFetchAt, result: data?.lastFetchResult || '' } : null)
      // 映射表拉取失败保持 null → buildProductTabs 回退默认三产品，tab 栏不空
      if (map && typeof map === 'object') setTypeProductMap(map)
    } catch {
      // stats 失败不阻塞列表（卡片显示 —）
    }
  }, [])

  useEffect(() => { loadList() }, [loadList])
  useEffect(() => { loadStats() }, [loadStats])

  // 产品 tab 清单（映射表驱动）
  const productTabs = useMemo(() => buildProductTabs(typeProductMap), [typeProductMap])

  // 当前选中的产品在映射表变化后不存在了（例：该产品下最后一个类型被改走）→ 自动切回首个 tab，
  // 否则 tab 栏无高亮项而列表仍按已消失的产品筛选（恒空，用户无法理解）
  useEffect(() => {
    if (productTabs.length > 1 && !productTabs.includes(product)) {
      setProduct(productTabs[0])
      setPage(1)
    }
  }, [productTabs, product])

  const refreshAll = () => { loadList(); loadStats() }

  // ============================================================ 两段式处理（editRecord，12-09 五态流程）
  // 评估段：include（预填授权文案可改，非必填）/ ignore（必填原因）
  const doAssess = async (record, decision, note) => {
    try {
      await apiFetch(`/api/dirty-data/records/${record.id}/assess`, {
        method: 'PATCH', body: JSON.stringify({ decision, note }),
      })
      message.success(decision === 'include' ? '已纳入清理' : '已记录不予清理')
      refreshAll()
      if (detailId === record.id) loadDetail(record.id)
      return true
    } catch (err) {
      message.error(err instanceof Error ? err.message : '操作失败')
      return false
    }
  }
  // 结果段：cleaned（预填已完成清理可改，非必填）/ uncleanable（必填原因）
  const doResult = async (record, status, note) => {
    try {
      await apiFetch(`/api/dirty-data/records/${record.id}/status`, {
        method: 'PATCH', body: JSON.stringify({ status, note }),
      })
      message.success(status === 'cleaned' ? '已标记为「已清理」' : '已标记为「无法清理」')
      refreshAll()
      if (detailId === record.id) loadDetail(record.id)
      return true
    } catch (err) {
      message.error(err instanceof Error ? err.message : '操作失败')
      return false
    }
  }

  // 「确认已清理」（12-17 拍板 D2）：复现警示的唯一清除出口——人工复核后只清标签，状态保持已清理。
  // 二次确认沿用项目 Modal.confirm 惯例（与评估/结果反馈同款）
  const doConfirmCleaned = (record) => {
    Modal.confirm({
      title: '确认已清理？',
      content: '将清除该记录的「复现」警示，处理状态保持「已清理」不变。若巡检后续再次发现，警示会重新出现。',
      okText: '确认已清理',
      cancelText: '取消',
      onOk: async () => {
        try {
          await apiFetch(`/api/dirty-data/records/${record.id}/confirm-cleaned`, { method: 'POST', body: '{}' })
          message.success('已确认，复现警示已清除')
          refreshAll()
          if (detailId === record.id) loadDetail(record.id)
        } catch (err) {
          message.error(err instanceof Error ? err.message : '操作失败')
          refreshAll()
        }
      },
    })
  }

  const doReset = (record) => {
    Modal.confirm({
      title: '重置为待处理？',
      content: '将清空处理人与处理时间，记录回到待处理状态。',
      okText: '重置',
      cancelText: '取消',
      onOk: async () => {
        try {
          await apiFetch(`/api/dirty-data/records/${record.id}/reset`, { method: 'POST', body: '{}' })
          message.success('已重置为待处理')
          refreshAll()
          if (detailId === record.id) loadDetail(record.id)
        } catch (err) {
          message.error(err instanceof Error ? err.message : '重置失败')
        }
      },
    })
  }

  // ============================================================ 详情抽屉
  const loadDetail = async (id) => {
    setDetailLoading(true)
    try {
      const data = await apiFetch(`/api/dirty-data/records/${id}`)
      setDetail(data?.record || null)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载详情失败')
    } finally {
      setDetailLoading(false)
    }
  }

  const openDetail = (record) => {
    setDetailId(record.id)
    setShowAllUnderlays(false)
    setDetail(null)
    loadDetail(record.id)
  }

  const underlayRows = useMemo(() => {
    if (!detail?.raw) return []
    const raw = detail.raw
    return UNDERLAY_KEYS.map((key) => ({
      key,
      label: UNDERLAY_LABELS[key],
      exists: raw[`is_${key}`],
      used: raw[`is_${key}_used`],
      deleted: raw[`is_${key}_deleted`],
      createTime: raw[`${key}_create_time`],
      az: UNDERLAY_AZ[key] ? raw[UNDERLAY_AZ[key]] : null,
    }))
  }, [detail])

  /** 有值行 = 任一字段真实有值（默认只显示这些，开关展开全部）。
   * 联动例外（12-08 拍板③同源）：is_*=-1 时 used 恒为 0 是上游联动生成值，不算在用列有值——
   * 否则 -1/0 联动组合（样例 3931 处）会把每条记录的「不涉及」行全数亮出，列表失去过滤意义。 */
  const visibleUnderlays = useMemo(() => {
    if (showAllUnderlays) return underlayRows
    return underlayRows.filter((r) => {
      const has = (v) => v !== null && v !== undefined && v !== '' && v !== -1 && v !== '-1'
      const existsNum = r.exists === null || r.exists === undefined || r.exists === '' ? null : Number(r.exists)
      // 在用列：存在=-1 时 used=0 是联动占位，按无值处理
      const usedHas = existsNum === -1 ? false : has(r.used)
      return has(r.exists) || usedHas || has(r.deleted) || has(r.createTime) || has(r.az)
    })
  }, [underlayRows, showAllUnderlays])

  const copyRaw = async () => {
    if (!detail) return
    // 走公共工具：execCommand 兜底，WebView/受限环境下 navigator.clipboard 常不可用（先例 ApiKeyPanel/McpGuide）
    const ok = await copyTextToClipboard(JSON.stringify(detail.raw, null, 2))
    if (ok) message.success('已复制原始字段（raw_json）')
    else message.error('复制失败，请手动复制')
  }

  /** 列表 resid 一键复制（12-10 拍板）：复制后不冒泡——整行点击已移除，仍显式 stopPropagation 防误触。 */
  const copyResid = async (e, resid) => {
    e.stopPropagation()
    const ok = await copyTextToClipboard(String(resid || ''))
    if (ok) message.success('已复制资源 ID')
    else message.error('复制失败，请手动复制')
  }

  // ============================================================ 手动拉取（manageTags）
  // 导出当前产品 tab 全量（12-10 拍板 a：忽略状态/搜索筛选；文件名从响应头取）
  const doExport = async () => {
    setExporting(true)
    try {
      const params = new URLSearchParams()
      if (product !== '全部') params.set('product', product)
      const qs = params.toString()
      const res = await fetch(`/api/dirty-data/export${qs ? `?${qs}` : ''}`, {
        headers: { Authorization: `Bearer ${getStoredToken()}` },
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        let msg = `导出失败（${res.status}）`
        try { msg = JSON.parse(text)?.error || msg } catch { /* 非 JSON 保持默认 */ }
        throw new Error(msg)
      }
      const disposition = res.headers.get('Content-Disposition') || ''
      const starMatch = disposition.match(/filename\*=UTF-8''([^;]+)/)
      const plainMatch = disposition.match(/filename="?([^";]+)"?/)
      // 服务端 filename*=UTF-8''<encodeURIComponent>；本地解码显示中文名（下载行为一致，仅提示用）
      let filename = `竞对脏数据_${product}.xlsx`
      if (starMatch) {
        try { filename = decodeURIComponent(starMatch[1]) } catch { /* 保持默认 */ }
      } else if (plainMatch) {
        filename = plainMatch[1]
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
      message.success(`已导出 ${filename}`)
    } catch (err) {
      message.error(err?.message || '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const doFetch = async (force) => {
    setFetching(true)
    try {
      const data = await apiFetch('/api/dirty-data/email-ingestion/fetch', {
        method: 'POST', body: JSON.stringify({ force }),
      })
      const { matchedMails, totalInserted, totalSkipped } = data || {}
      if (matchedMails === 0) {
        message.warning('未拉取到主题命中的邮件（当天窗口）')
      } else {
        // 复现警示（12-17）：已清理记录再次出现 → 用 warning 级别突出（不是普通 success）
        const recurMsg = data?.totalRecurring > 0 ? `，⚠其中 ${data.totalRecurring} 条已清理记录复现` : ''
        const base = `拉取 ${matchedMails} 封邮件：新增 ${totalInserted} 条，去重跳过 ${totalSkipped} 条${recurMsg}${data?.totalFiltered ? `，关注账号过滤 ${data.totalFiltered} 条（清单外 ${data.filteredAccounts?.length || 0} 个账号）` : ''}`
        if (data?.totalRecurring > 0) message.warning(base, 8)
        else message.success(base)
      }
      refreshAll()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '拉取失败')
    } finally {
      setFetching(false)
    }
  }

  // ============================================================ 关注账号弹窗（三组可维护，01:05 拍板）
  const openWatched = async () => {
    try {
      const data = await apiFetch('/api/dirty-data/watched-accounts')
      setWatched({ high: data?.high || [], medium: data?.medium || [], low: data?.low || [] })
      setWatchedInput({ high: '', medium: '', low: '' })
      setWatchedOpen(true)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载关注账号失败')
    }
  }

  const doSaveWatched = async () => {
    try {
      const data = await apiFetch('/api/dirty-data/watched-accounts', {
        method: 'POST', body: JSON.stringify(watched),
      })
      setWatched({ high: data?.high || [], medium: data?.medium || [], low: data?.low || [] })
      message.success('关注账号已保存（优先级即时生效）')
      refreshAll()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存失败')
    }
  }

  const addWatched = (group) => {
    const name = String(watchedInput[group] || '').trim()
    if (!name) return
    if (watched[group].includes(name)) { message.warning('该账号已在组内'); return }
    // 跨组冲突检测（设计 §4.5：前端保存时提示；判定取更高）
    const otherGroups = ['high', 'medium', 'low'].filter((g) => g !== group)
    const conflict = otherGroups.find((g) => watched[g].includes(name))
    if (conflict) {
      message.warning(`账号已存在于「${group === 'high' ? '高' : group === 'medium' ? '中' : '低'}」之外的其他组（判定取更高），建议先从原组删除`)
      return
    }
    setWatched((prev) => ({ ...prev, [group]: [...prev[group], name] }))
    setWatchedInput((prev) => ({ ...prev, [group]: '' }))
  }

  const removeWatched = (group, name) => {
    setWatched((prev) => ({ ...prev, [group]: prev[group].filter((n) => n !== name) }))
  }

  // ============================================================ 产品映射弹窗（12-17：tab 随服务端映射表变化）
  const openMap = async () => {
    try {
      // withUnmapped=1：附带实际数据里出现但尚未归类的类型，标为「未映射」提示用户归类
      const data = await apiFetch('/api/dirty-data/type-product-map?withUnmapped=1')
      const map = data?.map && typeof data.map === 'object' ? data.map : {}
      const unmapped = Array.isArray(data?.unmappedTypes) ? data.unmappedTypes : []
      const existing = new Set(Object.keys(map))
      setMapDraft([
        ...Object.entries(map).map(([type, productOf]) => ({ type, product: String(productOf ?? ''), unmapped: false })),
        ...unmapped.filter((u) => !existing.has(u.type)).map((u) => ({ type: u.type, product: '', unmapped: true })),
      ])
      setMapOpen(true)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载产品映射失败')
    }
  }

  const updateMapDraft = (index, patch) => {
    setMapDraft((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  const addMapDraftRow = () => {
    setMapDraft((prev) => [...prev, { type: '', product: '', unmapped: false }])
  }

  const removeMapDraftRow = (index) => {
    setMapDraft((prev) => prev.filter((_, i) => i !== index))
  }

  const doSaveMap = async () => {
    // 前端预检（与服务端 validateDirtyTypeProductMap 同规则；服务端仍会兜底再校验一次）：
    // 每个资源类型必须归入一个产品，且产品只能是固定三项之一（下拉单选，不接受自由输入）。
    const nextMap = {}
    const errors = []
    for (const row of mapDraft) {
      const type = String(row.type ?? '').trim()
      if (!type && !String(row.product ?? '').trim()) continue // 整行空白 = 用户没填，忽略
      if (!type) { errors.push('有一行缺少资源类型'); continue }
      if (nextMap[type] !== undefined) { errors.push(`资源类型「${type}」重复出现`); continue }
      const productName = String(row.product ?? '').trim()
      if (!productName) { errors.push(`资源类型「${type}」还没有选择产品`); continue }
      if (!isProductOption(productName)) { errors.push(`资源类型「${type}」的产品「${productName}」不在可选范围内`); continue }
      nextMap[type] = productName
    }
    if (errors.length > 0) {
      message.warning(errors[0])
      return
    }
    setMapSaving(true)
    try {
      const saved = await apiFetch('/api/dirty-data/type-product-map', { method: 'POST', body: JSON.stringify(nextMap) })
      if (saved && typeof saved === 'object') setTypeProductMap(saved)
      setMapOpen(false)
      message.success('产品映射已保存，产品分类即时生效')
      refreshAll()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存产品映射失败')
    } finally {
      setMapSaving(false)
    }
  }

  // ============================================================ IMAP 配置弹窗
  const openImap = async () => {
    try {
      const data = await apiFetch('/api/dirty-data/email-config')
      imapForm.setFieldsValue({
        enabled: data?.enabled === true,
        imapHost: data?.imapHost || '',
        imapPort: data?.imapPort || 993,
        imapTls: data?.imapTls !== false,
        imapUser: data?.imapUser || '',
        imapAuthCode: '',
        subjectKeyword: data?.subjectKeyword || '竞品账号不一致数据',
      })
      setImapOpen(true)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载 IMAP 配置失败')
    }
  }

  const doSaveImap = async () => {
    const values = await imapForm.validateFields()
    try {
      await apiFetch('/api/dirty-data/email-config', { method: 'POST', body: JSON.stringify(values) })
      message.success('IMAP 配置已保存')
      setImapOpen(false)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存失败')
    }
  }

  // ============================================================ 提醒设置弹窗（§7.1）
  const openReport = async () => {
    try {
      const [configRes, mailRes] = await Promise.all([
        apiFetch('/api/dirty-data/report-config'),
        apiFetch('/api/mail/status'),
      ])
      setMailGroups(mailRes?.groups || [])
      setMailChannels(mailRes?.channels || [])
      reportForm.setFieldsValue({
        enabled: configRes?.config?.enabled === true,
        groupIds: configRes?.config?.groupIds || [],
        channelId: configRes?.config?.channelId || '',
        includeQuiet: configRes?.config?.includeQuiet !== false,
      })
      setReportOpen(true)
    } catch (err) {
      message.error(err instanceof Error ? err.message : '加载提醒设置失败')
    }
  }

  const doSaveReport = async () => {
    const values = await reportForm.validateFields()
    try {
      await apiFetch('/api/dirty-data/report-config', { method: 'POST', body: JSON.stringify(values) })
      message.success('提醒设置已保存')
    } catch (err) {
      message.error(err instanceof Error ? err.message : '保存失败')
    }
  }

  const doSendTest = async () => {
    try {
      const data = await apiFetch('/api/dirty-data/report-config/send-test', { method: 'POST', body: '{}' })
      if (data?.ok && !data?.skipped) {
        message.success('测试邮件已发送，请查收（含收件人与抄送人）')
      } else if (data?.skipped === 'disabled') {
        message.warning('提醒未启用：请先打开「启用提醒」开关并点「保存」，再发送测试')
      } else if (data?.skipped === 'quiet') {
        message.info('今日已全部处理完（平静日跳过发送）；如需测试可勾选「平静日发简报」')
      } else {
        message.error(`发送失败：${data?.error || '未知错误'}`)
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : '发送失败')
    }
  }

  // ============================================================ 导入弹窗（备用通道，import 权限；12-09 链式升级：数据+评估一次进）
  const doImport = async (file) => {
    setImporting(true)
    try {
      if (!/\.xlsx?$/i.test(file.name || '')) throw new Error('仅支持 xlsx 文件')
      const XLSX = await import('xlsx')
      const buf = await file.arrayBuffer()
      const wb = XLSX.read(buf, { type: 'array' })
      const first = wb.SheetNames[0]
      if (!first) throw new Error('文件无工作表')
      const sheet = wb.Sheets[first]
      const rows = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: false })
      if (!rows.length) throw new Error('首 sheet 无数据行')
      const base64 = btoa(String.fromCharCode(...new Uint8Array(buf)))
      const data = await apiFetch('/api/dirty-data/import', {
        method: 'POST',
        body: JSON.stringify({ fileBase64: base64, filename: file.name }),
      })
      // 链式评估回传（12-09：同一份文件若含「是否清理」评估列，紧跟着把评估意见同步进去；
      // 仅 BCOP 回传文件带此列——常规邮件附件无评估列，评估导入全程 empty 跳过、零副作用；
      // 权限衔接：assess-import 要求 editRecord，无权者跳过链式段只做数据导入）
      let assessMsg = ''
      if (canEdit) {
        try {
          const assess = await apiFetch('/api/dirty-data/assess-import', {
            method: 'POST',
            body: JSON.stringify({ fileBase64: base64, filename: file.name }),
          })
          if (assess?.updated > 0) {
            assessMsg = `；评估同步 ${assess.updated} 条（${assess.skipped ? `已评估跳过 ${assess.skipped} 条，` : ''}未填 ${assess.empty} 条）`
          }
        } catch {
          // 评估列不存在/无匹配行——链式段静默，不打断主导入成功回执
        }
      }
      const recurMsg = data?.recurring > 0 ? `，⚠其中 ${data.recurring} 条已清理记录复现` : ''
      const importMsg = `导入完成：新增 ${data?.inserted || 0} 条，去重跳过 ${data?.skipped || 0} 条${data?.merged ? `（其中合并更新 ${data.merged} 条）` : ''}${recurMsg}${data?.filtered ? `，关注账号过滤 ${data.filtered} 条（清单外 ${data.filteredAccounts?.length || 0} 个账号）` : ''}${assessMsg}`
      if (data?.recurring > 0) message.warning(importMsg, 8)
      else message.success(importMsg)
      setImportOpen(false)
      refreshAll()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '导入失败')
    } finally {
      setImporting(false)
    }
  }

  // ============================================================ admin 一键清空（12-09 拍板：数据乱了重来）
  const doClearAll = async () => {
    setClearing(true)
    try {
      const data = await apiFetch('/api/dirty-data/clear-all', { method: 'POST' })
      message.success(`已清空 ${data?.deleted || 0} 条记录（评估与状态一并清除）`)
      refreshAll()
    } catch (err) {
      message.error(err instanceof Error ? err.message : '清空失败')
    } finally {
      setClearing(false)
    }
  }

  // ============================================================ 统计卡片（点击→状态筛选联动）
  const currentProductStats = useMemo(() => {
    if (!stats) return null
    if (product === '全部') return stats.statusTotal
    return stats.byProduct[product] || { unassessed: 0, included: 0, ignored: 0, cleaned: 0, uncleanable: 0 }
  }, [stats, product])

  // 产品计数单源（12-09 五态化：byProduct 键 = unassessed/included/ignored/cleaned/uncleanable，无 pending 键）
  const sumProductStats = (s) => (s ? (s.unassessed || 0) + (s.included || 0) + (s.ignored || 0) + (s.cleaned || 0) + (s.uncleanable || 0) : 0)

  // 复现警示条（12-17）：叠加在「已清理」之上，不单独占统计卡（否则五态之和≠总数，破坏既有口径）。
  // 当前产品 tab 内的复现数；与邮件警示块、服务端 stats.recurringTotal 同源
  const recurringCount = stats
    ? (product === '全部' ? stats.recurringTotal || 0 : stats.recurringByProduct?.[product] || 0)
    : 0

  const statCards = [
    { key: '', label: '总数', value: currentProductStats ? sumProductStats(currentProductStats) : null, color: '#1f2329' },
    { key: 'unassessed', label: '待评估', value: currentProductStats?.unassessed, color: '#165dff' },
    { key: 'included', label: '待清理', value: currentProductStats?.included, color: '#13c2c2' },
    { key: 'cleaned', label: '已清理', value: currentProductStats?.cleaned, color: '#52c41a' },
    { key: 'uncleanable', label: '无法清理', value: currentProductStats?.uncleanable, color: '#d48806' },
    { key: 'ignored', label: '不予清理', value: currentProductStats?.ignored, color: '#86909c' },
  ]

  // ============================================================ 列表列
  /** @type {import('antd').TableColumnsType<any>} */
  const columns = [
    {
      title: '优先级', dataIndex: 'priority', key: 'priority', width: 65,
      render: (v) => {
        // 12-12 拍板：三组未命中=未标记（灰弱显），不再兜底低
        if (!v) return <span className="text-xs text-ink-300">未标记</span>
        const m = PRIORITY_META[v] || PRIORITY_META.low
        return <span style={{ color: m.color, fontWeight: 600 }}>{m.label}</span>
      },
    },
    { title: '资源池', dataIndex: 'pool_name', key: 'pool_name', width: 95, ellipsis: true, render: (v) => v || '—' },
    { title: 'group', dataIndex: 'group', key: 'group', width: 70, render: (v) => v || '—' },
    { title: '资源类型', dataIndex: 'type', key: 'type', width: 100, ellipsis: true, render: (v) => v || '—' },
    {
      // 资源 ID（12-10 拍板）：完整显示不截断（36 位 UUID）+ 一键复制 icon；点击 resid 文字进详情
      // （整行点击已移除——误触率高，入口收敛到 resid + 名称类信息）
      title: '资源 ID', dataIndex: 'resid', key: 'resid', width: 330,
      render: (v, r) => (
        <Space size={4} className="!flex-nowrap">
          <button
            type="button"
            className="!p-0 text-left font-mono text-xs text-[#165dff] hover:underline"
            onClick={() => openDetail(r)}
          >
            {v || '—'}
          </button>
          {v ? (
            <Tooltip title="复制资源 ID">
              <Button
                type="text" size="small" className="!px-1"
                icon={<CopyOutlined className="text-xs" />}
                onClick={(e) => copyResid(e, v)}
              />
            </Tooltip>
          ) : null}
        </Space>
      ),
    },
    { title: '资源名称', dataIndex: 'resname', key: 'resname', width: 150, ellipsis: true, render: (v) => v || '—' },
    { title: '原因', dataIndex: 'reason', key: 'reason', width: 200, ellipsis: true, render: (v) => renderReason(v) },
    { title: '账号名称', dataIndex: 'user_name', key: 'user_name', width: 215, ellipsis: true, render: (v) => v || '—' },
    {
      // 状态列（12-09 拍板：列表去操作，状态五态 Tag；操作全收进抽屉处理区）
      title: '状态', key: 'status', width: 170, fixed: 'right',
      render: (r) => (
        <Space size={4} direction="vertical" className="!gap-0">
          <Space size={4} className="!flex-nowrap">
            {renderDirtyStatusTag(r)}
            {renderRecurringTag(r)}
          </Space>
          {canEdit && Number(r.recurring) === 1 && (
            <Button type="link" size="small" className="!h-auto !px-0 !text-xs" onClick={() => doConfirmCleaned(r)}>确认已清理</Button>
          )}
          {isAdmin && r.status !== 'pending' && (
            <Popconfirm title="重置为待评估？（清空评估与结果反馈）" onConfirm={() => doReset(r)}>
              <Button type="link" size="small" className="!px-0">重置</Button>
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ]

  return (
    <div className="space-y-4">
      <div className="page-card">
        {/* 页头 */}
        <div className="page-card-header">
          <div className="min-w-0">
            <div className="page-card-title">竞对保障 · 数据不一致清理</div>
            <div className="mt-1 text-xs text-ink-500">
              {latestPushedAt || lastFetch?.at
                ? (
                  <>
                    {lastFetch?.at
                      ? `最近拉取：${formatLocalDateTimeSec(lastFetch.at) || lastFetch.at}${lastFetch.result === 'partial' ? '（上次结果：部分邮件处理失败）' : ''} · `
                      : '最近拉取：— · '}
                    最近新增记录：{latestPushedAt ? formatLocalDateTimeSec(latestPushedAt) || latestPushedAt : '—'}
                    {' · 来源：每日 18:00 自动拉取「竞品账号不一致数据」邮件'}
                  </>
                )
                : '暂无数据 · 等待邮件拉取或手动导入'}
            </div>
          </div>
          <Space wrap>
            {isAdmin && (
              <>
                <Popconfirm
                  title="手动拉取当天的邮件？"
                  onConfirm={() => doFetch(false)}
                >
                  <Button icon={<ReloadOutlined />} loading={fetching}>手动拉取</Button>
                </Popconfirm>
                <Tooltip title="拉取窗口扩为昨天+今天（补漏前一天邮件，去重键兜底重复）">
                  <Button loading={fetching} onClick={() => doFetch(true)}>补拉前一天</Button>
                </Tooltip>
              </>
            )}
            {isAdmin && <Button icon={<UploadOutlined />} onClick={() => setImportOpen(true)}>导入(备用)</Button>}
            {canManage && <Button onClick={openWatched}>关注的账号</Button>}
            {canManage && <Button onClick={openMap}>产品映射</Button>}
            {canManage && <Button onClick={openImap}>IMAP 配置</Button>}
            {canManage && <Button onClick={openReport}>提醒设置</Button>}
            {isAdmin && (
              <Popconfirm
                title="一键清空全部记录？"
                description="删除全部记录及评估/状态（不可恢复）。清空后请：①导入(备用)上传历史评估文件 ②「补拉前一天」拉回昨天+今天的邮件。"
                okText="清空"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={doClearAll}
              >
                <Button danger loading={clearing}>一键清空</Button>
              </Popconfirm>
            )}
          </Space>
        </div>

        {/* 产品 Tabs（12-17：清单由服务端映射表驱动 + 其他兜底） */}
        <Tabs
          className="!mt-2"
          activeKey={product}
          onChange={(key) => { setProduct(key); setPage(1); setStatus('') }}
          items={productTabs.map((p) => ({
            key: p,
            label: p === '其他'
              ? '其他（未映射类型）'
              : `${p}（${stats ? sumProductStats(stats.byProduct[p]) : '—'}）`,
          }))}
        />

        {/* 统计卡片×6（12-09 拍板：一行摆平；点击→状态筛选联动） */}
        {/* 复现警示条（12-17 拍板）：有复现才显示；点击 → 只看带复现警示的已清理行 */}
        {recurringCount > 0 && (
          <div
            role="button"
            tabIndex={0}
            onClick={() => { setStatus('cleaned'); setRecurringOnly(true); setPage(1) }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { setStatus('cleaned'); setRecurringOnly(true); setPage(1) } }}
            className="mt-2 flex cursor-pointer items-center gap-2 rounded-lg border border-[#ffa39e] bg-[#fff1f0] px-3 py-2 text-xs text-[#d4380d]"
          >
            <span className="font-semibold">⚠ 已清理记录复现 {recurringCount} 条</span>
            <span className="text-[#4e5969]">疑似清理不彻底，请优先复核 · 点击查看</span>
          </div>
        )}

        <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {statCards.map((c) => (
            <button
              key={c.label}
              type="button"
              onClick={() => { setStatus(c.key); setPage(1) }}
              className={`rounded-lg border p-3 text-left transition-colors ${status === c.key ? 'border-[#165dff] bg-blue-50/50' : 'border-line-100 bg-white hover:border-[#165dff]/40'}`}
            >
              <div className="text-xs text-ink-500">{c.label}</div>
              <div className="mt-1 text-xl font-semibold" style={{ color: c.color }}>
                {c.value ?? '—'}
              </div>
            </button>
          ))}
        </div>

        {/* 状态筛选提示条（+ 复现筛选 chip，12-17） */}
        {(status || recurringOnly) && (
          <div className="mt-2 flex items-center gap-2">
            <span className="text-xs text-ink-500">状态筛选：</span>
            {status && (
              <Tag closable onClose={() => { setStatus(''); setPage(1) }}>
                {STATUS_META[status]?.label || status}
              </Tag>
            )}
            {recurringOnly && (
              <Tag color="red" closable onClose={() => { setRecurringOnly(false); setPage(1) }}>
                仅看复现
              </Tag>
            )}
          </div>
        )}

        {/* 复合搜索行（12-08 拍板）：搜索条件 chips + 刷新/导出按钮同排居右 */}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <DirtyCompositeFilter
            filters={search}
            onFiltersChange={(next) => { setSearch(next); setPage(1) }}
            onClearFilters={() => { setSearch({}); setPage(1) }}
          />
          <Tooltip title="刷新列表">
            <Button icon={<ReloadOutlined />} onClick={refreshAll} />
          </Tooltip>
          <Tooltip title="导出当前产品数据（优先级+状态列前置，其余同导入表）">
            <Button icon={<DownloadOutlined />} loading={exporting} onClick={doExport} />
          </Tooltip>
        </div>

        {/* 列表（12-10 拍板：整行点击移除——详情入口收敛到 resid 文字；防误触，行 hover 不再显手型） */}
        <Table
          className="!mt-2"
          rowKey="id"
          size="small"
          columns={columns}
          dataSource={records}
          loading={loading}
          scroll={{ x: 1400 }}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: [20, 50, 100],
            onChange: (p, ps) => { setPage(p); setPageSize(ps) },
            showTotal: paginationShowTotal,
          }}
          locale={{ emptyText: <Empty description="当前产品 tab 暂无数据" /> }}
        />
      </div>

      {/* 详情抽屉 */}
      <Drawer
        open={detailId !== null}
        onClose={() => setDetailId(null)}
        size="large"
        title={
          detail ? (
            <Space>
              <span>{detail.resname || detail.resid || `记录 #${detail.id}`}</span>
              {renderDirtyStatusTag(detail)}
            </Space>
          ) : '详情'
        }
      >
        {detailLoading || !detail ? (
          <div className="py-12 text-center text-ink-400">加载中…</div>
        ) : (
          <div className="space-y-4">
            {/* 组1 资源信息 */}
            <section>
              <Typography.Title level={5} className="!m-0 !mb-2">① 资源信息</Typography.Title>
              <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                {['pool_name', 'region', 'pool_id', 'group', 'type', 'main_type', 'resname', 'resid', 'main_resid', 'parent_type', 'parent_resid'].map((k) => <KV key={k} k={k} raw={detail.raw} />)}
              </div>
            </section>

            {/* 组2 巡检与稽核判定（12-10 拍板合并原组2+组3：判定结论+时间+底层明细同属一次稽核的「结论+证据」，
                VPC_hed3 案例排障动线即「稽核结论 → 字段一致却判不一致 → 顺流看底层明细」） */}
            <section>
              <div className="mb-2 flex items-center justify-between">
                <Typography.Title level={5} className="!m-0 flex items-center gap-1">
                  ② 巡检与稽核判定
                  <Tooltip title={UNDERLAY_RULE_TOOLTIP} overlayStyle={{ maxWidth: 480 }}>
                    <InfoCircleOutlined className="text-ink-400 cursor-help" />
                  </Tooltip>
                </Typography.Title>
                <Button type="link" size="small" className="!px-0" onClick={() => setShowAllUnderlays(!showAllUnderlays)}>
                  {showAllUnderlays ? '只显示有值' : '显示全部'}
                </Button>
              </div>
              <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                {['is_correct', 'is_field_correct', 'reason', 'extra', 'check_time', 'check_date', 'min_check_date'].map((k) => {
                  if (k === 'is_correct' || k === 'is_field_correct') {
                    return <div key={k} className="flex items-baseline gap-2 py-1"><span className="w-32 shrink-0 text-xs text-ink-500">{FIELD_LABELS[k]}</span><span className="min-w-0 flex-1 text-xs">{renderAuditState(detail.raw[k])}</span></div>
                  }
                  if (k === 'reason') {
                    return <div key={k} className="flex items-baseline gap-2 py-1"><span className="w-32 shrink-0 text-xs text-ink-500">{FIELD_LABELS[k]}</span><span className="min-w-0 flex-1 break-all text-xs text-ink-700">{renderReason(detail.raw[k])}</span></div>
                  }
                  if (k === 'check_time' || k === 'check_date' || k === 'min_check_date') {
                    return <div key={k} className="flex items-baseline gap-2 py-1"><span className="w-32 shrink-0 text-xs text-ink-500">{FIELD_LABELS[k]}</span><span className="min-w-0 flex-1 break-all text-xs text-ink-700">{formatCheckTime(detail.raw[k], { withTime: k === 'check_time' })}</span></div>
                  }
                  return <KV key={k} k={k} raw={detail.raw} />
                })}
              </div>
              <div className="mt-3">
                <Table
                  size="small"
                  rowKey="key"
                  columns={[
                    { title: '底层', dataIndex: 'key', key: 'key', width: 150, render: (v, r) => <span className="font-mono text-xs" title={v}>{r.label || v}</span> },
                    { title: '是否为（is_*）', dataIndex: 'exists', key: 'exists', width: 110, render: (v) => renderQuadState(v) },
                    { title: '是否使用（is_*_used）', dataIndex: 'used', key: 'used', width: 130, render: (v, r) => renderQuadState(v, { exists: r.exists }) },
                    { title: '是否删除（is_*_deleted）', dataIndex: 'deleted', key: 'deleted', width: 140, render: (v, r) => renderDeletedState(v, { exists: r.exists }) },
                    { title: '创建时间', dataIndex: 'createTime', key: 'createTime', render: (v) => v || <span className="text-ink-400">—</span> },
                    { title: '可用区', dataIndex: 'az', key: 'az', width: 110, render: (v) => v || <span className="text-ink-400">—</span> },
                  ]}
                  dataSource={visibleUnderlays}
                  pagination={false}
                  locale={{ emptyText: '无底层信息' }}
                />
              </div>
            </section>

            {/* 组3 账号与客户（op_name 移入，12-10 拍板——VPC_hed3 会话：订购/开通操作者，语义属账号域） */}
            <section>
              <Typography.Title level={5} className="!m-0 !mb-2">③ 账号与客户</Typography.Title>
              <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                {['user_name', 'user_id', 'op_name', 'customer_name', 'customer_id', 'customer_level', 'cust_tag', 'user_mark', 'is_user_deleted', 'user_create_time', 'user_modify_time', 'tenant_id'].map((k) => <KV key={k} k={k} raw={detail.raw} />)}
              </div>
            </section>

            {/* 组5 处理反馈（12-09 五态流程：信息回显 KV + 底部操作区） */}
            <section>
              <Typography.Title level={5} className="!m-0 !mb-2">④ 处理反馈</Typography.Title>
              <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                {detail.assess_decision ? (
                  <KV k="评估决策" raw={{ 评估决策: `${detail.assess_decision === 'include' ? '纳入清理' : '不予清理'} · ${detail.assess_by || '—'}${detail.assess_at ? ` · ${formatLocalDateTimeSec(detail.assess_at)}` : ''}` }} />
                ) : null}
                {detail.assess_decision ? <KV k="评估备注" raw={{ 评估备注: detail.assess_note || '—' }} /> : null}
                {detail.status !== 'pending' ? <KV k="结果反馈人" raw={{ 结果反馈人: detail.status_updated_by || '—' }} /> : null}
                {detail.status !== 'pending' ? <KV k="结果备注" raw={{ 结果备注: detail.status_note || '—' }} /> : null}
              </div>

              {/* 复现警示（12-17）：已清理后再次出现；人工「确认已清理」是唯一清除出口 */}
              {Number(detail.recurring) === 1 && (
                <div className="mt-3 rounded-lg border border-[#ffa39e] bg-[#fff1f0] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-[#d4380d]">⚠ 复现警示：已清理后再次出现在巡检结果中</div>
                    {canEdit && (
                      <Button size="small" danger onClick={() => doConfirmCleaned(detail)}>确认已清理</Button>
                    )}
                  </div>
                  <div className="mt-1 grid grid-cols-1 gap-x-6 text-xs text-[#4e5969] sm:grid-cols-2">
                    <span>累计复现：{detail.recurring_count || 0} 天</span>
                    <span>最近复现（数据日期）：{formatRecurringSeenDay(detail.recurring_last_seen_at) || '—'}</span>
                    <span>上次确认人：{detail.recurring_confirmed_by || '—'}</span>
                    <span>上次确认时间：{detail.recurring_confirmed_at ? formatLocalDateTimeSec(detail.recurring_confirmed_at) : '—'}</span>
                  </div>
                </div>
              )}

              {/* 处理区（浅蓝底；一个状态同一时刻最多一个 zone；无说明文字，规则靠交互表达） */}
              {canEdit && detail.status === 'pending' && !detail.assess_decision && (
                <AssessZone key={`assess-${detail.id}`} record={detail} onSubmit={doAssess} />
              )}
              {canEdit && detail.status === 'pending' && detail.assess_decision === 'include' && (
                <ResultZone key={`result-${detail.id}`} record={detail} onSubmit={doResult} />
              )}
            </section>

            {/* 组6 原始字段全量（折叠） */}
            <section>
              <Typography.Title level={5} className="!m-0 !mb-2 flex items-center gap-2">
                ⑤ 原始字段全量
                <Button type="text" size="small" icon={<CopyOutlined />} onClick={copyRaw}>复制全部</Button>
              </Typography.Title>
              <Typography.Paragraph className="!m-0">
                <pre className="max-h-80 overflow-auto rounded-lg bg-ink-50 p-3 font-mono text-xs leading-relaxed">
                  {JSON.stringify(detail.raw, null, 2)}
                </pre>
              </Typography.Paragraph>
            </section>
          </div>
        )}
      </Drawer>

      {/* 关注账号弹窗（三组可维护） */}
      <Modal
        open={watchedOpen}
        title="关注的账号（优先级动态计算，即时生效）"
        width={640}
        okText="保存"
        cancelText="取消"
        onOk={doSaveWatched}
        onCancel={() => setWatchedOpen(false)}
      >
        <div className="!mt-2 space-y-4">
          <p className="text-xs text-ink-400">
            清单外账号的记录不入库；已入库的清单外记录不再显示，加回清单即恢复。
          </p>
          {[
            { key: 'high', label: '高优先级', color: '#d4380d', hint: '命中即为高' },
            { key: 'medium', label: '中优先级', color: '#d48806', hint: '命中即为中' },
            { key: 'low', label: '低优先级', color: '#4e5969', hint: '只有列入低组的账号才标为低，未列入任何组不标级' },
          ].map((g) => (
            <div key={g.key}>
              <div className="mb-1 flex items-center gap-2">
                <span className="text-sm font-medium" style={{ color: g.color }}>{g.label}</span>
                <span className="text-xs text-ink-400">{g.hint}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {watched[g.key].map((name) => (
                  <Tag key={name} closable onClose={() => removeWatched(g.key, name)}>{name}</Tag>
                ))}
                <Input
                  size="small"
                  style={{ width: 180 }}
                  placeholder="输入账号回车添加"
                  value={watchedInput[g.key]}
                  onChange={(e) => setWatchedInput((prev) => ({ ...prev, [g.key]: e.target.value }))}
                  onPressEnter={() => addWatched(g.key)}
                  onBlur={() => addWatched(g.key)}
                />
              </div>
            </div>
          ))}
          <div className="text-xs text-ink-400">判定优先级：高 &gt; 中 &gt; 低；同账号多组出现取更高（保存前请删除原组）。</div>
        </div>
      </Modal>

      {/* 产品映射弹窗（12-17：资源类型 → 产品；保存后产品分类即时生效） */}
      <Modal
        open={mapOpen}
        title="产品映射（资源类型归属哪个产品）"
        width={720}
        okText="保存"
        cancelText="取消"
        confirmLoading={mapSaving}
        onOk={doSaveMap}
        onCancel={() => setMapOpen(false)}
      >
        <div className="!mt-2 space-y-3">
          <p className="text-xs text-ink-400">
            清单里的每条记录按「资源类型」归到对应产品的页签下；没有归类的类型显示在「其他」页签里。
            修改后立即生效，记录本身不会被删除。
          </p>
          <div className="max-h-[52vh] space-y-2 overflow-y-auto pr-1">
            {mapDraft.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无映射，请点击下方「新增一行」" />}
            {mapDraft.map((row, index) => {
              return (
                <div key={index} className="flex items-center gap-2">
                  <Tag color={row.unmapped ? 'warning' : 'default'} className="!m-0 shrink-0">
                    {row.unmapped ? '未映射' : '已映射'}
                  </Tag>
                  <Input
                    style={{ width: 200 }}
                    placeholder="资源类型"
                    value={row.type}
                    disabled={row.unmapped}
                    onChange={(e) => updateMapDraft(index, { type: e.target.value })}
                  />
                  <span className="shrink-0 text-xs text-ink-400">归入</span>
                  <Select
                    style={{ flex: 1, minWidth: 0 }}
                    allowClear={false}
                    placeholder="选择产品"
                    value={row.product || undefined}
                    options={PRODUCT_OPTIONS}
                    onChange={(value) => updateMapDraft(index, { product: String(value ?? '') })}
                  />
                  <Popconfirm
                    title={row.unmapped ? `移除「${row.type}」这一行？` : `删除「${row.type}」的映射？`}
                    description={row.unmapped ? undefined : '删除后，这个类型的记录会移到「其他」页签。'}
                    okText="删除"
                    cancelText="取消"
                    onConfirm={() => removeMapDraftRow(index)}
                  >
                    <Button danger type="text" size="small">删除</Button>
                  </Popconfirm>
                </div>
              )
            })}
          </div>
          <div className="flex items-center justify-between">
            <Button type="dashed" size="small" onClick={addMapDraftRow}>新增一行</Button>
            <span className="text-xs text-ink-400">标「未映射」的类型是清单数据里实际出现、但还没有归类的。</span>
          </div>
        </div>
      </Modal>

      {/* IMAP 配置弹窗 */}
      <Modal
        open={imapOpen}
        title="IMAP 拉取配置（每日 18:00 自动拉取）"
        okText="保存"
        cancelText="取消"
        onOk={doSaveImap}
        onCancel={() => setImapOpen(false)}
      >
        <Form form={imapForm} layout="vertical" className="!mt-2">
          <Form.Item label={<FieldLabel required>启用自动拉取</FieldLabel>} name="enabled" valuePropName="checked">
            <Switch size="small" />
          </Form.Item>
          <Form.Item label={<FieldLabel>IMAP 服务器</FieldLabel>} name="imapHost">
            <Input placeholder="如 imap.chinamobile.com" maxLength={200} />
          </Form.Item>
          <Form.Item label={<FieldLabel>端口</FieldLabel>} name="imapPort">
            <Input type="number" placeholder="993" maxLength={10} />
          </Form.Item>
          <Form.Item label={<FieldLabel>TLS</FieldLabel>} name="imapTls" valuePropName="checked">
            <Switch size="small" />
          </Form.Item>
          <Form.Item label={<FieldLabel>账号</FieldLabel>} name="imapUser">
            <Input placeholder="zhangnan1@cmss.chinamobile.com" maxLength={200} />
          </Form.Item>
          <Form.Item label={<FieldLabel>授权码</FieldLabel>} name="imapAuthCode" extra="填写则更新；留空=保留原值（回显永不显示明文）">
            <Input.Password placeholder="留空不变更" maxLength={200} />
          </Form.Item>
          <Form.Item label={<FieldLabel>主题关键词</FieldLabel>} name="subjectKeyword">
            <Input maxLength={100} />
          </Form.Item>
        </Form>
      </Modal>

      {/* 提醒设置弹窗（§7.1） */}
      <Modal
        open={reportOpen}
        title="处理提醒邮件设置（落库成功即发）"
        okText="保存"
        cancelText="取消"
        onOk={doSaveReport}
        onCancel={() => setReportOpen(false)}
        footer={[
          <Button key="test" onClick={doSendTest}>发送测试</Button>,
          <Button key="cancel" onClick={() => setReportOpen(false)}>取消</Button>,
          <Button key="ok" type="primary" onClick={doSaveReport}>保存</Button>,
        ]}
      >
        <Form form={reportForm} layout="vertical" className="!mt-2">
          <Form.Item label={<FieldLabel required>启用提醒</FieldLabel>} name="enabled" valuePropName="checked">
            <Switch size="small" />
          </Form.Item>
          <Form.Item label={<FieldLabel>收件人群组</FieldLabel>} name="groupIds" extra="群组在 Settings → 邮件 tab 维护">
            <Select mode="multiple" placeholder="选择收件人群组" options={mailGroups.map((g) => ({ value: g.id, label: g.name }))} />
          </Form.Item>
          <Form.Item label={<FieldLabel>发信通道</FieldLabel>} name="channelId" extra="通道在 Settings → 邮件 tab 维护">
            <Select placeholder="选择发信通道" allowClear options={mailChannels.map((c) => ({ value: c.id, label: c.name }))} />
          </Form.Item>
          <Form.Item label={<FieldLabel>平静日发简报</FieldLabel>} name="includeQuiet" valuePropName="checked" extra="存量全部处理完时也发一封绿色简报（默认发）">
            <Switch size="small" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 导入弹窗（备用通道） */}
      <Modal
        open={importOpen}
        title="Excel 手动上传导入（备用通道）"
        footer={null}
        onCancel={() => setImportOpen(false)}
      >
        <div className="!mt-2 space-y-3">
          <div className="text-xs text-ink-500">
            邮件拉取故障时的兜底通道：解析 xlsx 首个 sheet（95 列全量入库），与邮件附件走同一条解析+去重链路。
            文件格式与邮件附件一致；重复数据按去重键自动跳过。
          </div>
          <input
            type="file"
            accept=".xlsx,.xls"
            disabled={importing}
            className="block w-full cursor-pointer rounded-lg border border-line-100 p-2 text-sm"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) doImport(file)
              e.target.value = ''
            }}
          />
          {importing && <div className="text-center text-xs text-ink-400">解析并导入中…</div>}
        </div>
      </Modal>
    </div>
  )
}
