/**
 * @param {{ id?: string, userId?: string, username?: string } | null | undefined} user
 */
export function topicActorFromUser(user) {
  const userId = String(user?.userId || user?.id || '').trim()
  const username = String(user?.username || userId).trim()
  if (!userId) return null
  return { userId, username }
}

/**
 * @param {{ userId?: string, username?: string } | null | undefined} actor
 * @param {{ id?: string, userId?: string } | null | undefined} user
 */
export function isOwnTopicActor(actor, user) {
  const uid = String(user?.userId || user?.id || '').trim()
  const actorId = String(actor?.userId || '').trim()
  return Boolean(uid && actorId && uid === actorId)
}

/**
 * 本人可删自己创建的报告；管理员可删任何人的（含未知创建人）。
 * @param {object | null | undefined} report
 * @param {{ id?: string, userId?: string, role?: string } | null | undefined} user
 */
export function canDeleteTopicReport(report, user) {
  if (!report?.id || !user) return false
  if (user.role === 'admin') return true
  return isOwnTopicActor(report.createdBy, user)
}

/**
 * 保存时：创建人一旦有就不再改；updatedBy 有新值才覆盖，否则保留已有。
 * @param {object} incoming
 * @param {object | null | undefined} existing
 */
export function preserveTopicReportActors(incoming, existing) {
  return {
    ...incoming,
    createdBy: existing?.createdBy || incoming?.createdBy || null,
    updatedBy: incoming?.updatedBy || existing?.updatedBy || null,
  }
}

/**
 * @param {object} report
 * @param {{ id?: string, userId?: string, username?: string } | null | undefined} user
 */
export function topicReportCreatedByLabel(report, user) {
  if (!report?.createdBy?.userId && !report?.createdBy?.username) return '未知创建人'
  if (isOwnTopicActor(report.createdBy, user)) return '我创建的'
  return `${report.createdBy.username || report.createdBy.userId} 创建`
}

/**
 * @param {object} report
 * @param {{ id?: string, userId?: string, username?: string } | null | undefined} user
 */
export function topicReportUpdatedByLabel(report, user) {
  if (!report?.updatedBy?.userId && !report?.updatedBy?.username) return ''
  if (isOwnTopicActor(report.updatedBy, user)) return '我上传了补充材料'
  return `${report.updatedBy.username || report.updatedBy.userId} 上传了补充材料`
}

/**
 * 报告列表排序（12-07 失效排后拍板）：
 * 1 失效分组——来源推荐已不在当前聚题缓存的 LLM 报告整组沉底；
 * 2 我的优先；3 更新时间倒序。
 * 失效判定：sourceRecommendationId 以 'llm:' 开头且不在 activeSourceIds 内；
 * custom/规则来源报告不参与失效判定（视为活跃）。不传 activeIds（旧调用方）
 * → 跳过分组，行为退回旧排序（我的优先+时间倒序），不炸。
 * @param {object[]} reports
 * @param {{ id?: string, userId?: string } | null | undefined} user
 * @param {Set<string>} [activeSourceIds] 当前聚题缓存卡 id 集（缺省 = 全活跃）
 */
export function sortTopicReportsForViewer(reports, user, activeSourceIds) {
  const isStale = (report) => {
    const sid = String(report?.sourceRecommendationId || '')
    if (!sid.startsWith('llm:')) return false
    if (!activeSourceIds) return false
    return !activeSourceIds.has(sid)
  }
  return [...(reports || [])].sort((a, b) => {
    const aStale = isStale(a) ? 1 : 0
    const bStale = isStale(b) ? 1 : 0
    if (aStale !== bStale) return aStale - bStale
    const aMine = isOwnTopicActor(a?.createdBy, user) ? 0 : 1
    const bMine = isOwnTopicActor(b?.createdBy, user) ? 0 : 1
    if (aMine !== bMine) return aMine - bMine
    return String(b?.updatedAt || '').localeCompare(String(a?.updatedAt || ''))
  })
}
