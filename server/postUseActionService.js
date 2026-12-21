import { getDb } from './db.js'
import { actionItemRepository } from './actionItemRepository.js'
import { postUseJiraRepository } from './postUseJiraRepository.js'
import { storageRepository } from './storageRepository.js'
import { META_KEY_POST_USE_VISITS } from '../src/lib/postUseRating/visitRecords.js'
import { validateActionItemCreate } from '../src/domain/actionItem.js'
import { normalizePostUseActionIds, withPostUseActionIds } from '../src/domain/postUseActions.js'
import { getCatalogProducts } from '../src/lib/productCatalogLoader.js'
import { resolveCatalogProduct } from '../src/lib/productCatalog/resolveCatalogProduct.js'

/**
 * 用后即评 owner 的产品名 → 目录 key 解析（11-18 拍板：写入口径修正）。
 * 溯源/回访记录只有中文名（productName），历史实现把中文名直接塞进 productKey 通道，
 * 与举措库按目录 key 匹配的查询口径错位。此处按进程内目录缓存解析；
 * 路由层在写操作前已 loadManagedProductCatalog 刷新（refreshProductCatalogForReminder 先例）。
 * 未命中目录时保持旧形态（中文名原样返回），不阻断写入。
 * @param {string | undefined | null} productName
 * @returns {string}
 */
function resolvePostUseProductKeyFromCatalog(productName) {
  const raw = String(productName ?? '').trim()
  if (!raw) return ''
  const products = getCatalogProducts()
  const resolved = products.length ? resolveCatalogProduct({ productName: raw }, products) : null
  return resolved?.key?.trim() || raw
}

/** @param {string} id */
function getVisit(id) {
  const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
  const record = Array.isArray(raw?.records)
    ? raw.records.find((item) => String(item?.id || '') === id)
    : null
  return record ? withPostUseActionIds(record, normalizePostUseActionIds(record.actionIds, record.actionId)) : null
}

/** @param {'trace'|'visit'} ownerType @param {string} ownerId */
export function getPostUseActionOwner(ownerType, ownerId) {
  if (ownerType === 'trace') return postUseJiraRepository.getById(ownerId)
  if (ownerType === 'visit') return getVisit(ownerId)
  return null
}

/**
 * 每次从当前记录增量更新关联；空数组显式保留，重导不能从旧 actionId 回填。
 * @param {string} id
 * @param {string} actionId
 * @param {'add'|'remove'} operation
 * @param {{ id: string; username: string; displayName?: string }} actor
 */
function updateVisitActionLink(id, actionId, operation, actor) {
  const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
  const records = Array.isArray(raw?.records) ? raw.records : []
  const index = records.findIndex((item) => String(item?.id || '') === id)
  if (index < 0) return null
  const previous = records[index]
  const current = normalizePostUseActionIds(previous.actionIds, previous.actionId)
  const nextIds = operation === 'add'
    ? current.includes(actionId) ? current : [...current, actionId]
    : current.filter((value) => value !== actionId)
  if (nextIds.length === current.length) return withPostUseActionIds(previous, current)
  const editedAt = new Date().toISOString()
  const editor = {
    userId: actor.id,
    username: actor.username,
    displayName: actor.displayName || '',
    editedAt,
  }
  const updated = {
    ...withPostUseActionIds(previous, nextIds),
    updatedAt: editedAt,
    manualEditedFields: [...new Set([
      ...(Array.isArray(previous.manualEditedFields) ? previous.manualEditedFields : []),
      'actionIds', 'actionId',
    ])],
    fieldEditMeta: { ...(previous.fieldEditMeta || {}), actionIds: editor, actionId: editor },
  }
  const next = [...records]
  next[index] = updated
  storageRepository.putMeta(META_KEY_POST_USE_VISITS, {
    ...raw,
    updatedAt: editedAt,
    records: next,
  })
  return updated
}

/**
 * @param {'trace'|'visit'} ownerType
 * @param {string} ownerId
 * @param {string} actionId
 * @param {'add'|'remove'} operation
 * @param {{ id: string; username: string; displayName?: string }} actor
 */
function updateOwner(ownerType, ownerId, actionId, operation, actor) {
  return ownerType === 'trace'
    ? postUseJiraRepository.updateActionLink(ownerId, actionId, operation, actor)
    : updateVisitActionLink(ownerId, actionId, operation, actor)
}

/**
 * owner 记录的客户反馈（确立举措时作为问题快照来源；两实体字段名不同显式分支——
 * trace=post_use_jira_items.customerFeedback，visit=userFeedbackText，见 03 文档 §2 双字段口径：
 * visit/jira item 是独立领域实体，禁机械套 record 层字段名）。
 * @param {'trace'|'visit'} ownerType
 * @param {Record<string, unknown> | null} owner
 * @returns {string}
 */
function ownerFeedbackText(ownerType, owner) {
  if (!owner) return ''
  const raw = ownerType === 'trace' ? owner.customerFeedback : owner.userFeedbackText
  return String(raw ?? '').trim()
}

/**
 * 剥离 enriched 响应的派生字段（补齐写回防污染，11-27 验证发现）：getActionItem 返回
 * enrichActionItemWithRequirementProgress 的产物（requirementLinkMode/requirementTickets/
 * derivedStatus/derivedWarningLevel 等运行时派生字段）——直接展开写回会把这些字段持久化
 * 进 payload（先例 unlinkTicketsFromActionItems 无此问题：其 domain 层函数重建对象时
 * 天然不带派生键）。补齐必须从「干净原始行 + 单字段」构建写回对象。
 * @param {string} actionId
 * @returns {Record<string, unknown> | null} 原始 payload 行（未 enrich）
 */
function getRawActionItemRow(actionId) {
  const row = getDb().prepare('SELECT payload FROM action_items WHERE id = ?').get(actionId)
  if (!row) return null
  try {
    return JSON.parse(row.payload)
  } catch {
    return null
  }
}

/**
 * @param {'trace'|'visit'} ownerType
 * @param {string} ownerId
 * @param {{ actionId?: string; newAction?: { content?: string; detail?: string; scheduleAt?: string; productKey?: string } }} input
 * @param {{ id: string; username: string; displayName?: string }} actor
 */
export function addPostUseAction(ownerType, ownerId, input, actor) {
  return getDb().transaction(() => {
    const owner = getPostUseActionOwner(ownerType, ownerId)
    if (!owner) return null
    let action
    if (input.newAction) {
      // 12-14 C4（V3 需求 1）：newAction.productKey 优先（「新增」面板改选的归属产品），
      // 缺省回退 resolvePostUseProductKeyFromCatalog（owner 产品名）向后兼容；
      // 改选时 productName 用目录标准名（getCatalogProducts 同源解析）。
      const overrideProductKey = String(input.newAction.productKey ?? '').trim()
      const ownerProductName = String(owner.product || owner.productName || '').trim()
      const resolvedProductKey = overrideProductKey || resolvePostUseProductKeyFromCatalog(ownerProductName)
      // 改选产品名走目录标准名：同 addPostUseAction 路由层刷新契约（routes/postUseActions.js
      // refreshProductCatalogForPostUseAction，newAction 写入前已刷新进程内缓存）。
      const overrideProductName = overrideProductKey
        ? (getCatalogProducts().find((p) => p.key === overrideProductKey)?.name?.trim() || overrideProductKey)
        : ownerProductName
      // 11-18 写入口径修正：productKey 通道走目录 key（productName 保持中文名），
      // 历史行为是把中文名塞进 product_key——与 /api/actions 按目录 key 的查询口径错位。
      // 问题快照（11-27）：客户反馈作为问题带过来（用户拍板；空反馈保持空，不造占位文案）。
      const validated = validateActionItemCreate({
        productKey: resolvedProductKey,
        productName: overrideProductName,
        source: 'post_use',
        content: input.newAction.content,
        detail: input.newAction.detail,
        scheduleAt: input.newAction.scheduleAt,
        painPointSnapshot: ownerFeedbackText(ownerType, owner),
      })
      if (!validated.ok) throw new Error(validated.error)
      action = actionItemRepository.putActionItem(validated.item, {
        actor: { userId: actor.id, username: actor.username },
      })
    } else {
      const id = String(input.actionId || '').trim()
      if (!id) throw new Error('请选择举措')
      action = actionItemRepository.getActionItem(id)
      if (!action) throw new Error('举措不存在')
      const alreadyLinked = normalizePostUseActionIds(owner.actionIds, owner.actionId).includes(id)
      // 12-21 拍板：放开两道限制——① 不再要求 source='post_use'（回访/溯源可选该产品全部档，
      // 与工单抽屉统一口径）；② 不再拒绝已结束（locked）举措（回访/溯源需挂到历史已完成举措）。
      // alreadyLinked 豁免保留：已关联记录在重导/回写时幂等通过，不受上述变更影响。
      // 问题快照补齐（11-27 二次修复：fill-if-empty，对齐工单抽屉 buildSnapshotPatchForEmptyFields
      // 的真实语义——空字段从记录补齐，非首关联限定）：问题为空时从本次 owner 的客户反馈补齐；
      // 已有值不覆盖（补齐后固定，无多 owner 串扰）。首版"举措无任何关联才补"条件过严——
      // 修复前建的存量举措带旧关联，从举措库选它关联新记录时永不补齐（用户实测命中）。
      // 写回形态（11-27 验证修复）：从原始 payload 行 + 单字段构建——action 变量是 enriched
      // 响应，直接展开会把 requirementTickets/derivedWarningLevel 等派生字段持久化进 payload
      // （污染形态见 getRawActionItemRow 注释）。
      if (!alreadyLinked && !String(action.painPointSnapshot ?? '').trim()) {
        const feedback = ownerFeedbackText(ownerType, owner)
        if (feedback) {
          const rawRow = getRawActionItemRow(id)
          if (rawRow && !String(rawRow.painPointSnapshot ?? '').trim()) {
            action = actionItemRepository.putActionItem(
              { ...rawRow, painPointSnapshot: feedback },
              { actor: { userId: actor.id, username: actor.username } },
            )
          }
        }
      }
    }
    const item = updateOwner(ownerType, ownerId, action.id, 'add', actor)
    return { item, action }
  })()
}

/**
 * @param {'trace'|'visit'} ownerType
 * @param {string} ownerId
 * @param {string} actionId
 * @param {{ id: string; username: string; displayName?: string }} actor
 */
export function removePostUseAction(ownerType, ownerId, actionId, actor) {
  return getDb().transaction(() => {
    const owner = getPostUseActionOwner(ownerType, ownerId)
    if (!owner) return null
    return updateOwner(ownerType, ownerId, actionId, 'remove', actor)
  })()
}

/** @param {'trace'|'visit'} ownerType @param {string} ownerId */
export function listPostUseActions(ownerType, ownerId) {
  const owner = getPostUseActionOwner(ownerType, ownerId)
  if (!owner) return null
  const ids = normalizePostUseActionIds(owner.actionIds, owner.actionId)
  return ids.map((id) => actionItemRepository.getActionItem(id) || { id, missing: true })
}

/** @param {string} actionId */
export function listPostUseActionSources(actionId) {
  const traces = postUseJiraRepository.list({ actionId, limit: 0 }).items
  const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
  const visits = (Array.isArray(raw?.records) ? raw.records : [])
    .filter((record) => normalizePostUseActionIds(record.actionIds, record.actionId).includes(actionId))
    .map((record) => withPostUseActionIds(record, normalizePostUseActionIds(record.actionIds, record.actionId)))
  return { traces, visits }
}

/**
 * 批量取多个举措的回访/溯源关联（12-21 跨档关联同步）：列表页按当前页举措 ID 一次查完，
 * 取数口径与 listPostUseActionSources 单条版一致——溯源 + 回访各全量扫一遍后按 actionId 分组，
 * 只返回请求的 actionId（未命中的 ID 不出现在结果里）。回访/溯源可关联任意档举措，
 * 故此处不按举措档位过滤。
 * @param {string[]} actionIds
 * @returns {Record<string, { traces: Array<Record<string, unknown>>, visits: Array<Record<string, unknown>> }>}
 */
export function listPostUseActionSourcesBatch(actionIds) {
  const ids = [...new Set((actionIds || []).map((id) => String(id ?? '').trim()).filter(Boolean))]
  if (!ids.length) return {}
  const wanted = new Set(ids)
  /** @type {Record<string, { traces: Array<Record<string, unknown>>, visits: Array<Record<string, unknown>> }>} */
  const byActionId = {}
  const slot = (id) => {
    if (!byActionId[id]) byActionId[id] = { traces: [], visits: [] }
    return byActionId[id]
  }

  const traces = postUseJiraRepository.list({ limit: 0 }).items
  for (const trace of traces) {
    const linkedIds = normalizePostUseActionIds(/** @type {any} */ (trace).actionIds, /** @type {any} */ (trace).actionId)
    for (const id of linkedIds) {
      if (wanted.has(id)) slot(id).traces.push(trace)
    }
  }

  const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
  const visits = Array.isArray(raw?.records) ? raw.records : []
  for (const record of visits) {
    const normalized = normalizePostUseActionIds(record.actionIds, record.actionId)
    for (const id of normalized) {
      if (wanted.has(id)) slot(id).visits.push(withPostUseActionIds(record, normalized))
    }
  }
  return byActionId
}

/**
 * 举措删除时联动清理（2026-11-25）：把溯源/回访记录里指向该举措的
 * actionIds 引用全部摘除，防 listPostUseActions 出现 { id, missing: true } 悬挂。
 * @param {string} actionId
 * @param {{ id: string; username: string; displayName?: string }} actor
 * @returns {number} 清理的关联条数
 */
export function removeAllPostUseActionLinks(actionId, actor) {
  const id = String(actionId ?? '').trim()
  if (!id) return 0
  const { traces, visits } = listPostUseActionSources(id)
  let cleared = 0
  for (const trace of traces) {
    const next = updateOwner('trace', trace.id, id, 'remove', actor)
    // 返回记录的 actionIds 已不含该举措 = 真实清理；null = 记录已不存在
    if (next && !normalizePostUseActionIds(next.actionIds, next.actionId).includes(id)) cleared += 1
  }
  for (const visit of visits) {
    const next = updateOwner('visit', visit.id, id, 'remove', actor)
    if (next && !normalizePostUseActionIds(next.actionIds, next.actionId).includes(id)) cleared += 1
  }
  return cleared
}

/**
 * 旧版 validateActionItemCreate 曾丢失 source；把已关联用后即评且未关联工单的
 * 存量举措归回 post_use，使它们可继续在举措库选择器里被复用。
 */
export function migrateLegacyPostUseActionSources() {
  const db = getDb()
  const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
  const visits = Array.isArray(raw?.records) ? raw.records : []
  const traces = postUseJiraRepository.list({ limit: 0 }).items
  const ids = new Set([...traces, ...visits].flatMap((record) =>
    normalizePostUseActionIds(record.actionIds, record.actionId)))
  const read = db.prepare('SELECT source, payload FROM action_items WHERE id = ?')
  const update = db.prepare('UPDATE action_items SET source = ?, payload = ? WHERE id = ?')
  let migrated = 0
  db.transaction(() => {
    for (const id of ids) {
      const row = read.get(id)
      if (!row || row.source !== 'ticket') continue
      const item = JSON.parse(row.payload)
      if (item.source || item.linkedTicketIds?.length) continue
      update.run('post_use', JSON.stringify({ ...item, source: 'post_use' }), id)
      migrated += 1
    }
  })()
  return migrated
}
