/**
 * 本地时区时间格式化工具（12-06 全仓时区审计沉淀）。
 *
 * 背景：落库时间戳一律 toISOString()（UTC 串）。消费端 slice 直截 = 显示 UTC 时间
 * （北京差 8 小时；日期直截在凌晨 0-8 点会差一天）。所有「给人看」的时间必须经
 * 本工具转浏览器/服务器本地时区；先例 TopicRecommendPanel 12-06 修复、
 * admin 面板的 new Date(...).toLocaleString('zh-CN')。
 *
 * 不适用：数据域期间归属（insightPeriod）、周期 key 计算——那些是本地日期语义
 * 字段，不经此处。
 */

/**
 * ISO/时间串 → Date；无效返 null。
 * @param {string | null | undefined} value
 * @returns {Date | null}
 */
function parseDate(value) {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * @param {number} n
 */
function pad2(n) {
  return String(n).padStart(2, '0')
}

/**
 * 本地时区「YYYY-MM-DD HH:mm」。
 * 空值/无效串返 ''（不造假）。
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function formatLocalDateTime(value) {
  const d = parseDate(value)
  if (!d) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/**
 * 本地时区「YYYY-MM-DD HH:mm:ss」。
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function formatLocalDateTimeSec(value) {
  const d = parseDate(value)
  if (!d) return ''
  return `${formatLocalDateTime(value)}:${pad2(d.getSeconds())}`
}

/**
 * 本地时区「YYYY-MM-DD」。
 * @param {string | null | undefined} value
 * @returns {string}
 */
export function formatLocalDate(value) {
  const d = parseDate(value)
  if (!d) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/**
 * 「今天」的本地日期串「YYYY-MM-DD」——写库用（B1 档：firstProposedAt 等
 * 「今日」语义字段禁止 toISOString().slice(0,10)，凌晨 0-8 点会记成昨天；
 * 11-21 测试种子坑同款，先例 patrolQuery 路由 SQL 用 date('now','localtime')）。
 * @returns {string}
 */
export function localDateToday() {
  return formatLocalDate(new Date().toISOString())
}
