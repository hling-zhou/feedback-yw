import { randomId } from '../src/lib/randomId.js'
import {
  POST_USE_JIRA_DEFAULT_STATUS,
  isPostUseJiraStatus,
  normalizePostUseJiraStatus,
  pickPostUseJiraEditablePatch,
} from '../src/domain/postUseJira.js'
import { bumpDataRevision } from './dataRevision.js'
import { getDb } from './db.js'
import { normalizePostUseActionIds, withPostUseActionIds } from '../src/domain/postUseActions.js'
import { validateActionItemCreate } from '../src/domain/actionItem.js'
import { postUseJiraImportItemKey } from '../src/lib/postUseRating/postUseJiraImport.js'
import { actionItemRepository } from './actionItemRepository.js'
import { getCatalogProducts } from '../src/lib/productCatalogLoader.js'
import { resolveCatalogProduct } from '../src/lib/productCatalog/resolveCatalogProduct.js'

/**
 * 导入行产品名 → 目录 key 解析（11-18 写入口径修正，同 postUseActionService）。
 * importMany 为同步方法读进程内目录缓存；导入路由在调用前已 loadManagedProductCatalog
 * 刷新（refreshProductCatalogForReminder 先例）。未命中目录时保持旧形态原样返回。
 * @param {string | undefined | null} productName
 * @returns {string}
 */
function resolvePostUseImportProductKey(productName) {
  const raw = String(productName ?? '').trim()
  if (!raw) return ''
  const products = getCatalogProducts()
  const resolved = products.length ? resolveCatalogProduct({ productName: raw }, products) : null
  return resolved?.key?.trim() || raw
}

function parseJson(text) {
  return JSON.parse(text)
}

function stringifyJson(value) {
  return JSON.stringify(value)
}

function nowIso() {
  return new Date().toISOString()
}

function normalizeItemKey(value) {
  return String(value || '').trim()
}

/**
 * 来源原始记录 id 归一化（2026-12-18 设计 D9）：去空、转字符串、去重，保持首次出现顺序。
 * 非数组输入归一为 []（方案 6 之前的存档没有该字段）。
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeSourceRecordIds(value) {
  const ids = []
  const seen = new Set()
  for (const raw of Array.isArray(value) ? value : []) {
    const text = String(raw ?? '').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    ids.push(text)
  }
  return ids
}

/**
 * 再次存档同一 itemKey 时 sourceRecordIds 取并集：保留原有顺序，新 id 追加在后。
 * 不能用「有值才覆盖」——后一次的 id 列表会整体替换前一次（设计 §3.6 溯源存档链）。
 * @param {unknown} existingIds
 * @param {unknown} incomingIds
 * @returns {string[]}
 */
function mergeSourceRecordIds(existingIds, incomingIds) {
  return normalizeSourceRecordIds([
    ...normalizeSourceRecordIds(existingIds),
    ...normalizeSourceRecordIds(incomingIds),
  ])
}

/**
 * @param {Record<string, unknown>} raw
 */
export function normalizeDecision(raw) {
  const itemKey = normalizeItemKey(raw?.itemKey || raw?.item_key)
  return {
    itemKey,
    sourceType: String(raw?.sourceType || '').trim() || 'questionnaire',
    needCustomerVisit: Boolean(raw?.needCustomerVisit),
    needInternalTrace: Boolean(raw?.needInternalTrace),
    updatedAt: String(raw?.updatedAt || '') || nowIso(),
  }
}

/**
 * @param {Record<string, unknown>} raw
 */
export function normalizeJiraItem(raw) {
  const itemKey = normalizeItemKey(raw?.itemKey || raw?.item_key)
  const actionIds = normalizePostUseActionIds(raw?.actionIds, raw?.actionId)
  const status = isPostUseJiraStatus(raw?.status)
    ? raw.status
    : normalizePostUseJiraStatus(raw?.status)
  return {
    id: String(raw?.id || '').trim() || randomId(),
    itemKey,
    sourceType: String(raw?.sourceType || '').trim() || 'questionnaire',
    importMonth: String(raw?.importMonth || '').trim(),
    customerName: String(raw?.customerName || '').trim(),
    customerCode: String(raw?.customerCode || '').trim(),
    loginAccountName: String(raw?.loginAccountName || '').trim(),
    productName: String(raw?.productName || '').trim(),
    customerFeedback: String(raw?.customerFeedback || '').trim(),
    recommendedReason: String(raw?.recommendedReason || '').trim(),
    originalTicketId: String(raw?.originalTicketId || '').trim(),
    scoreSource: String(raw?.scoreSource || '').trim(),
    // 2026-12-18 设计 D9：来源原始记录 id（用后即评明细 id）；方案 6 之前的存档为 []
    sourceRecordIds: normalizeSourceRecordIds(raw?.sourceRecordIds),
    jiraTicket: String(raw?.jiraTicket || '').trim(),
    status,
    progress: String(raw?.progress || '').trim(),
    progressEditMeta: raw?.progressEditMeta && typeof raw.progressEditMeta === 'object'
      ? {
          userId: String(raw.progressEditMeta.userId || ''),
          username: String(raw.progressEditMeta.username || ''),
          displayName: String(raw.progressEditMeta.displayName || ''),
          editedAt: String(raw.progressEditMeta.editedAt || ''),
        }
      : null,
    assigneeId: String(raw?.assigneeId || '').trim(),
    assigneeName: String(raw?.assigneeName || '').trim(),
    actionIds,
    actionId: actionIds[0] || '',
    actionLinksEditMeta: raw?.actionLinksEditMeta || null,
    // 2026-11-19 优化建议（自动生成）：payload 内嵌三字段（DESIGN-用后即评抽屉优化建议-20261119）
    optimizationProduct: String(raw?.optimizationProduct || '').trim(),
    optimizationService: String(raw?.optimizationService || '').trim(),
    optimizationSource: String(raw?.optimizationSource || '').trim(),
    createdAt: String(raw?.createdAt || '') || nowIso(),
    updatedAt: String(raw?.updatedAt || '') || nowIso(),
  }
}

export const postUseCallbackDecisionRepository = {
  list() {
    const rows = getDb().prepare('SELECT payload FROM post_use_callback_decisions').all()
    return rows.map((row) => normalizeDecision(parseJson(row.payload)))
  },

  /**
   * @param {Array<Record<string, unknown>>} items
   */
  upsertMany(items) {
    const stmt = getDb().prepare(
      `INSERT INTO post_use_callback_decisions (item_key, payload)
       VALUES (?, ?)
       ON CONFLICT(item_key) DO UPDATE SET payload = excluded.payload`,
    )
    const updatedAt = nowIso()
    const saved = []
    const tx = getDb().transaction((list) => {
      for (const raw of list) {
        const next = normalizeDecision({ ...raw, updatedAt })
        if (!next.itemKey) continue
        stmt.run(next.itemKey, stringifyJson(next))
        saved.push(next)
      }
    })
    tx(items || [])
    if (saved.length) bumpDataRevision()
    return saved
  },
}

export const postUseJiraRepository = {
  /**
   * @param {{
   *   importMonth?: string
   *   productName?: string
   *   status?: string
   *   search?: string
   *   limit?: number
   *   offset?: number
   * }} [query]
   */
  list(query = {}) {
    const rows = getDb()
      .prepare('SELECT payload FROM post_use_jira_items ORDER BY updated_at DESC, id DESC')
      .all()
      .map((row) => normalizeJiraItem(parseJson(row.payload)))

    // importMonth 可能是「、」分隔多月份文本；查询侧也支持传多月份（、分隔），任一命中即可
    const importMonths = String(query.importMonth || '')
      .split('、')
      .map((m) => m.trim())
      .filter(Boolean)
    const productName = String(query.productName || '').trim()
    const status = String(query.status || '').trim()
    const assigneeId = String(query.assigneeId || '').trim()
    const actionId = String(query.actionId || '').trim()
    const search = String(query.search || '').trim().toLowerCase()

    const filtered = rows.filter((item) => {
      if (importMonths.length) {
        const itemMonths = String(item.importMonth || '')
          .split('、')
          .map((m) => m.trim())
          .filter(Boolean)
        if (!importMonths.some((m) => itemMonths.includes(m))) return false
      }
      if (productName && item.productName !== productName) return false
      if (status && item.status !== status) return false
      if (assigneeId && item.assigneeId !== assigneeId) return false
      if (actionId && !item.actionIds.includes(actionId)) return false
      if (search) {
        const haystack = [item.customerName, item.customerCode, item.jiraTicket, item.customerFeedback, item.assigneeName]
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(search)) return false
      }
      return true
    })

    // limit <= 0 表示不分页（返回全量，供需要内存二次过滤的调用方使用）
    const parsedLimit = Number(query.limit)
    const rawLimit = query.limit == null || !Number.isFinite(parsedLimit) ? 100 : parsedLimit
    const limit = rawLimit <= 0 ? filtered.length : Math.min(500, Math.max(1, rawLimit))
    const offset = Math.max(0, Number(query.offset) || 0)
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      limit,
      offset,
    }
  },

  getById(id) {
    const row = getDb().prepare('SELECT payload FROM post_use_jira_items WHERE id = ?').get(id)
    return row ? normalizeJiraItem(parseJson(row.payload)) : null
  },

  getByItemKey(itemKey) {
    const row = getDb()
      .prepare('SELECT payload FROM post_use_jira_items WHERE item_key = ?')
      .get(itemKey)
    return row ? normalizeJiraItem(parseJson(row.payload)) : null
  },

  /**
   * @param {Array<Record<string, unknown>>} items
   */
  archiveMany(items) {
    const insert = getDb().prepare(
      `INSERT INTO post_use_jira_items
        (id, item_key, import_month, customer_name, customer_code, product_name, status, assignee_id, assignee_name, updated_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const update = getDb().prepare(
      `UPDATE post_use_jira_items
       SET import_month = ?, customer_name = ?, customer_code = ?, product_name = ?, assignee_id = ?, assignee_name = ?, updated_at = ?, payload = ?
       WHERE item_key = ?`,
    )
    const lookup = (itemKey) => postUseJiraRepository.getByItemKey(itemKey)
    const saved = []
    const tx = getDb().transaction((list) => {
      for (const raw of list) {
        const incoming = normalizeJiraItem(raw)
        if (!incoming.itemKey) continue
        const existing = lookup(incoming.itemKey)
        const next = existing
          ? {
              ...existing,
              importMonth: incoming.importMonth || existing.importMonth,
              customerName: incoming.customerName || existing.customerName,
              customerCode: incoming.customerCode || existing.customerCode,
              loginAccountName: incoming.loginAccountName || existing.loginAccountName,
              productName: incoming.productName || existing.productName,
              customerFeedback: incoming.customerFeedback || existing.customerFeedback,
              recommendedReason: incoming.recommendedReason || existing.recommendedReason,
              originalTicketId: incoming.originalTicketId || existing.originalTicketId,
              scoreSource: incoming.scoreSource || existing.scoreSource,
              // D9：取并集（保留原顺序、新 id 追加在后），不用「有值才覆盖」
              sourceRecordIds: mergeSourceRecordIds(existing.sourceRecordIds, incoming.sourceRecordIds),
              sourceType: incoming.sourceType || existing.sourceType,
              assigneeId: incoming.assigneeId || existing.assigneeId,
              assigneeName: incoming.assigneeName || existing.assigneeName,
              updatedAt: nowIso(),
            }
          : {
              ...incoming,
              status: POST_USE_JIRA_DEFAULT_STATUS,
              jiraTicket: incoming.jiraTicket || '',
              progress: incoming.progress || '',
              createdAt: nowIso(),
              updatedAt: nowIso(),
            }
        if (existing) {
          update.run(
            next.importMonth,
            next.customerName,
            next.customerCode,
            next.productName,
            next.assigneeId,
            next.assigneeName,
            next.updatedAt,
            stringifyJson(next),
            next.itemKey,
          )
        } else {
          insert.run(
            next.id,
            next.itemKey,
            next.importMonth,
            next.customerName,
            next.customerCode,
            next.productName,
            next.status,
            next.assigneeId,
            next.assigneeName,
            next.updatedAt,
            stringifyJson(next),
          )
        }
        saved.push(next)
      }
    })
    tx(items || [])
    // 2026-11-09 归档即清勾选（用户拍板）：归档=这条溯源处理完结，decisions 的 needInternalTrace
    // 联动退场（复用删除联动 clearTraceDecisionsForDeletedItem 的前缀+月份包含判定）。
    // 在归档事务外逐条调用——其内部自带事务，嵌套会死锁。
    for (const item of saved) this.clearTraceDecisionsForDeletedItem(item.itemKey)
    if (saved.length) bumpDataRevision()
    return saved
  },

  /**
   * 回导本视图的 Excel：按生产方 itemKey 更新，兼容旧键时按月份×客户×产品精确匹配。
   * 基础字段和新举措在同一事务内写入；已有举措关联不会因空单元格被删除。
   * @param {Array<Record<string, any>>} rows 已通过 validatePostUseJiraImportItems 校验的行
   * @param {{ id: string, username: string, displayName?: string }} editor
   */
  importMany(rows, editor) {
    const db = getDb()
    const users = db.prepare("SELECT id, username, display_name FROM users WHERE status = 'active'").all()
    const existingItems = this.list({ limit: 0 }).items
    const insert = db.prepare(
      `INSERT INTO post_use_jira_items
       (id, item_key, import_month, customer_name, customer_code, product_name, status, assignee_id, assignee_name, updated_at, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const update = db.prepare(
      `UPDATE post_use_jira_items
       SET import_month = ?, customer_name = ?, customer_code = ?, product_name = ?, status = ?,
           assignee_id = ?, assignee_name = ?, updated_at = ?, payload = ? WHERE id = ?`,
    )
    const result = { created: 0, updated: 0, unchanged: 0, actionsCreated: 0 }
    const importedKeys = []

    const resolveAssigneeId = (name, existing) => {
      if (!name) return ''
      const byUsername = users.filter((user) => user.username === name)
      const matches = byUsername.length ? byUsername : users.filter((user) => user.display_name === name)
      if (matches.length > 1) throw new Error(`经办人「${name}」对应多个账号，请改用登录账号名`)
      if (matches.length === 1) return matches[0].id
      return existing?.assigneeName === name ? existing.assigneeId : ''
    }
    const sameMonths = (left, right) =>
      String(left || '').split('、').sort().join('、') === String(right || '').split('、').sort().join('、')

    const tx = db.transaction(() => {
      for (const row of rows) {
        const itemKey = postUseJiraImportItemKey(row)
        let existing = existingItems.find((item) => item.itemKey === itemKey)
        if (!existing) {
          const matches = existingItems.filter((item) =>
            sameMonths(item.importMonth, row.importMonth)
            && item.productName === row.productName
            && (row.customerCode ? item.customerCode === row.customerCode : item.customerName === row.customerName)
            && item.originalTicketId === row.originalTicketId,
          )
          if (matches.length > 1) throw new Error(`第 ${row.rowNumber} 行匹配到多条现有记录，请先核对身份字段`)
          existing = matches[0]
        }
        const now = nowIso()
        const assigneeId = resolveAssigneeId(row.assigneeName, existing)
        const fields = {
          importMonth: row.importMonth,
          customerName: row.customerName,
          customerCode: row.customerCode,
          loginAccountName: row.loginAccountName,
          productName: row.productName,
          customerFeedback: row.customerFeedback,
          recommendedReason: row.recommendedReason,
          originalTicketId: row.originalTicketId,
          scoreSource: row.originalTicketId ? '投诉回访' : (existing?.scoreSource || ''),
          assigneeId,
          assigneeName: row.assigneeName,
          status: row.status,
          progress: row.progress,
        }
        const changed = !existing || Object.entries(fields).some(([key, value]) => existing[key] !== value)
        let saved
        if (existing) {
          if (changed) {
            saved = {
              ...existing,
              ...fields,
              updatedAt: now,
              progressEditMeta: fields.progress !== existing.progress
                ? { userId: editor.id, username: editor.username, displayName: editor.displayName || '', editedAt: now }
                : existing.progressEditMeta,
            }
            update.run(
              saved.importMonth, saved.customerName, saved.customerCode, saved.productName,
              saved.status, saved.assigneeId, saved.assigneeName, saved.updatedAt,
              stringifyJson(saved), saved.id,
            )
            result.updated += 1
          } else {
            saved = existing
            result.unchanged += 1
          }
        } else {
          saved = normalizeJiraItem({
            itemKey,
            sourceType: row.originalTicketId ? 'callback_non_ten' : 'questionnaire',
            ...fields,
            progressEditMeta: row.progress
              ? { userId: editor.id, username: editor.username, displayName: editor.displayName || '', editedAt: now }
              : null,
            createdAt: now,
            updatedAt: now,
          })
          insert.run(
            saved.id, saved.itemKey, saved.importMonth, saved.customerName, saved.customerCode,
            saved.productName, saved.status, saved.assigneeId, saved.assigneeName,
            saved.updatedAt, stringifyJson(saved),
          )
          existingItems.push(saved)
          result.created += 1
        }
        importedKeys.push(saved.itemKey)

        const linked = new Set(saved.actionIds.map((id) => {
          const action = actionItemRepository.getActionItem(id)
          return action ? [action.content, action.detail, action.scheduleAt].join('\0') : ''
        }))
        for (const action of row.actions) {
          const identity = [action.content, action.detail, action.scheduleAt].join('\0')
          if (linked.has(identity)) continue
          const validated = validateActionItemCreate({
            // 11-18 写入口径修正：productKey 走目录 key（productName 保持中文名）——
            // 历史行为中文名直入 product_key，与举措库按目录 key 查询的口径错位。
            productKey: resolvePostUseImportProductKey(row.productName),
            productName: row.productName,
            source: 'post_use',
            content: action.content,
            detail: action.detail,
            scheduleAt: action.scheduleAt,
            // 问题快照（11-27 二次修复）：导入行的客户反馈作为问题带过来
            // （与 addPostUseAction 新建路径同构；空反馈保持空）。
            painPointSnapshot: String(row.customerFeedback || '').trim(),
          })
          if (!validated.ok) throw new Error(`第 ${row.rowNumber} 行举措无效：${validated.error}`)
          const created = actionItemRepository.putActionItem(validated.item, {
            actor: { userId: editor.id, username: editor.username },
          })
          this.updateActionLink(saved.id, created.id, 'add', editor)
          linked.add(identity)
          result.actionsCreated += 1
        }
      }
    })
    tx()
    // 与 archiveMany 相同：完成归档后清理建议回访清单的勾选态。
    for (const itemKey of importedKeys) this.clearTraceDecisionsForDeletedItem(itemKey)
    if (result.created || result.updated || result.actionsCreated) bumpDataRevision()
    return result
  },

  /**
   * @param {string} id
   * @param {Record<string, unknown>} patch
   * @param {{ id: string, username: string, displayName?: string }} [editor]
   */
  patch(id, patch, editor) {
    const existing = this.getById(id)
    if (!existing) return null
    const editable = pickPostUseJiraEditablePatch(patch)
    const next = {
      ...existing,
      ...editable,
      updatedAt: nowIso(),
    }
    if (Object.prototype.hasOwnProperty.call(editable, 'actionId')) {
      const replacement = String(editable.actionId || '').trim()
      const actionIds = replacement
        ? [replacement, ...existing.actionIds.slice(1).filter((id) => id !== replacement)]
        : existing.actionIds.slice(1)
      Object.assign(next, withPostUseActionIds(next, actionIds))
      if (editor?.id && actionIds.join('\0') !== existing.actionIds.join('\0')) {
        next.actionLinksEditMeta = {
          userId: editor.id,
          username: editor.username,
          displayName: editor.displayName || '',
          editedAt: next.updatedAt,
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(editable, 'progress')
      && editable.progress !== existing.progress && editor?.id) {
      next.progressEditMeta = {
        userId: editor.id,
        username: editor.username,
        displayName: editor.displayName || '',
        editedAt: next.updatedAt,
      }
    }
    getDb()
      .prepare(
        `UPDATE post_use_jira_items
         SET status = ?, assignee_id = ?, assignee_name = ?, updated_at = ?, payload = ?
         WHERE id = ?`,
      )
      .run(next.status, next.assigneeId, next.assigneeName, next.updatedAt, stringifyJson(next), id)
    bumpDataRevision()
    return next
  },

  /**
   * 以增量方式保存关联，避免两个抽屉用旧快照互相覆盖。
   * @param {string} id
   * @param {string} actionId
   * @param {'add'|'remove'} operation
   * @param {{ id: string, username: string, displayName?: string }} editor
   */
  updateActionLink(id, actionId, operation, editor) {
    const db = getDb()
    let changed = false
    const item = db.transaction(() => {
      const existing = this.getById(id)
      if (!existing) return null
      const current = existing.actionIds
      const nextIds = operation === 'add'
        ? current.includes(actionId) ? current : [...current, actionId]
        : current.filter((value) => value !== actionId)
      if (nextIds.length === current.length) return existing
      changed = true
      const updatedAt = nowIso()
      const next = {
        ...withPostUseActionIds(existing, nextIds),
        updatedAt,
        actionLinksEditMeta: {
          userId: editor.id,
          username: editor.username,
          displayName: editor.displayName || '',
          editedAt: updatedAt,
        },
      }
      db.prepare('UPDATE post_use_jira_items SET updated_at = ?, payload = ? WHERE id = ?')
        .run(updatedAt, stringifyJson(next), id)
      return next
    })()
    if (changed) bumpDataRevision()
    return item
  },

  /**
   * 优化建议（自动生成）re-read merge 写回（2026-11-19，DESIGN-用后即评抽屉优化建议 §5）：
   * 批量/单条生成完只把 optimizationProduct/Service/Source 三字段 merge 进最新库值，
   * 禁止整条覆盖（防冲掉在线编辑的回溯结果/经办人）；记录已删则跳过。
   * @param {string} id
   * @param {{ optimizationProduct: string, optimizationService: string, optimizationSource: 'rule' | 'llm' }} patch
   * @returns {import('../src/domain/postUseJira.js').PostUseJiraItem | null} 写回后的最新条目；记录不存在返回 null
   */
  mergeOptimizationPatch(id, patch) {
    const db = getDb()
    const result = db.transaction(() => {
      const existing = this.getById(id)
      if (!existing) return null
      const next = {
        ...existing,
        optimizationProduct: String(patch.optimizationProduct || ''),
        optimizationService: String(patch.optimizationService || ''),
        optimizationSource: String(patch.optimizationSource || ''),
        updatedAt: nowIso(),
      }
      db.prepare('UPDATE post_use_jira_items SET updated_at = ?, payload = ? WHERE id = ?')
        .run(next.updatedAt, stringifyJson(next), id)
      return next
    })()
    if (result) bumpDataRevision()
    return result
  },

  /**
   * 2026-11-06 #6（用户拍板）：删除产品部回溯归档条目时联动取消清单勾选——
   * 被删条目的 itemKey 在 post_use_callback_decisions 中的 needInternalTrace 置 false
   * （needCustomerVisit 是省代表回访维度，归档删除不动它）。
   * 覆盖周期包含语义：勾选存储键的月份段可能 ⊄ 被删归档键月份段（如月键勾选 + 季度键归档），
   * 无法靠纯 SQL 精确圈定——取「归档键前缀（q:客户:产品）」相同的全部决策键，逐条拆月判定：
   * 存储键月份集合 ⊆ 被删键月份集合 的才取消（与前端 itemKeySubsetMatches 同语义）。
   * @param {string} deletedItemKey 被删除的归档条目键
   * @returns {number} 清除勾选的决策条数
   */
  clearTraceDecisionsForDeletedItem(deletedItemKey) {
    const key = normalizeItemKey(deletedItemKey)
    if (!key) return 0
    const prefix = extractItemKeyPrefix(key)
    if (!prefix) return 0
    const rows = getDb()
      .prepare(`SELECT item_key, payload FROM post_use_callback_decisions WHERE item_key LIKE ?`)
      .all(`${prefix}%`)
    let cleared = 0
    const tx = getDb().transaction(() => {
      for (const row of rows) {
        const decision = normalizeDecision(parseJson(row.payload))
        if (!decision.needInternalTrace) continue
        // 前缀相同 + 存储键月份 ⊆ 被删键月份（或存储键无月份段=旧格式兜底）才取消
        const storedMonths = extractItemKeyMonths(row.item_key)
        const deletedMonths = extractItemKeyMonths(key)
        if (storedMonths.length && deletedMonths.length && !storedMonths.every((m) => deletedMonths.includes(m))) {
          continue
        }
        const next = { ...decision, needInternalTrace: false, updatedAt: nowIso() }
        getDb()
          .prepare(`UPDATE post_use_callback_decisions SET payload = ? WHERE item_key = ?`)
          .run(stringifyJson(next), row.item_key)
        cleared += 1
      }
    })
    tx()
    if (cleared) bumpDataRevision()
    return cleared
  },

  delete(id) {
    // #6：先取被删条目的 itemKey，删除后联动取消勾选（不因删除失败误清）
    const existing = this.getById(id)
    const result = getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?').run(id)
    if (result.changes) {
      if (existing?.itemKey) this.clearTraceDecisionsForDeletedItem(existing.itemKey)
      bumpDataRevision()
    }
    return result.changes > 0
  },

  /**
   * @param {string[]} ids
   */
  deleteMany(ids) {
    const stmt = getDb().prepare('DELETE FROM post_use_jira_items WHERE id = ?')
    /** @type {string[]} */
    const deletedItemKeys = []
    let deleted = 0
    const tx = getDb().transaction((list) => {
      for (const id of list) {
        const row = getDb().prepare('SELECT payload FROM post_use_jira_items WHERE id = ?').get(id)
        const result = stmt.run(String(id || '').trim())
        if (result.changes) {
          deleted += result.changes
          if (row) {
            const item = normalizeJiraItem(parseJson(row.payload))
            if (item.itemKey) deletedItemKeys.push(item.itemKey)
          }
        }
      }
    })
    tx((ids || []).filter(Boolean))
    // #6：事务外联动取消勾选（每条独立调用，内部自带事务）
    for (const itemKey of deletedItemKeys) this.clearTraceDecisionsForDeletedItem(itemKey)
    if (deleted) bumpDataRevision()
    return deleted
  },

  /**
   * 2026-11-10 需求③（用户拍板）：删除省代表回访记录 → 联动重置建议回访清单勾选。
   * 2026-12-18 设计 D19（批次 D6）：清单是一条条目一条回访记录，删除联动改为按被删记录的
   * sourceItemKey 精确匹配（q:/c:/s: 三类键都适用）。存量回访记录没有 sourceItemKey 时，
   * 沿用旧逻辑：按身份三元组（月+产品+客户）拼 q: 前缀匹配，判定模式与
   * clearTraceDecisionsForDeletedItem 同款（前缀相同 + 存储键月份 ⊆ 被删月份，或存储键无月份段=旧格式兜底）。
   * @param {{ month: string, productName: string, customerCode?: string, customerName?: string, sourceItemKey?: string }} identity
   * @returns {number} 重置勾选的决策条数
   */
  clearVisitDecisionsForDeletedVisit(identity) {
    const sourceItemKey = String(identity?.sourceItemKey || '').trim()
    if (sourceItemKey) {
      const row = getDb()
        .prepare(`SELECT item_key, payload FROM post_use_callback_decisions WHERE item_key = ?`)
        .get(sourceItemKey)
      if (!row) return 0
      const decision = normalizeDecision(parseJson(row.payload))
      if (!decision.needCustomerVisit) return 0
      getDb()
        .prepare(`UPDATE post_use_callback_decisions SET payload = ? WHERE item_key = ?`)
        .run(stringifyJson({ ...decision, needCustomerVisit: false, updatedAt: nowIso() }), row.item_key)
      bumpDataRevision()
      return 1
    }
    const month = String(identity?.month || '').trim()
    const productName = String(identity?.productName || '').trim()
    const customerCode = String(identity?.customerCode || '').trim()
    const customerName = String(identity?.customerName || '').trim()
    const customer = customerCode || customerName
    if (!month || !productName || !customer) return 0
    const prefix = `q:${customer}:${productName}`
    const rows = getDb()
      .prepare(`SELECT item_key, payload FROM post_use_callback_decisions WHERE item_key LIKE ?`)
      .all(`${prefix}%`)
    let cleared = 0
    const tx = getDb().transaction(() => {
      for (const row of rows) {
        const decision = normalizeDecision(parseJson(row.payload))
        if (!decision.needCustomerVisit) continue
        const storedMonths = extractItemKeyMonths(row.item_key)
        // 存储键月份须含被删回访月份（该月勾选因这条回访存在；含=重置，不含=其他月份的勾选不动）
        if (storedMonths.length && !storedMonths.includes(month)) continue
        const next = { ...decision, needCustomerVisit: false, updatedAt: nowIso() }
        getDb()
          .prepare(`UPDATE post_use_callback_decisions SET payload = ? WHERE item_key = ?`)
          .run(stringifyJson(next), row.item_key)
        cleared += 1
      }
    })
    tx()
    if (cleared) bumpDataRevision()
    return cleared
  },
}

/**
 * 从 itemKey 提取非月份前缀（q:客户:产品:月份 → q:客户:产品；无月份段则原样）。
 * @param {string} itemKey
 * @returns {string}
 */
function extractItemKeyPrefix(itemKey) {
  const key = String(itemKey || '')
  const m = key.match(/^(q:[^:]+:.+?):(?:\d{4}-\d{2})(?:\|\d{4}-\d{2})*$/)
  if (m) return m[1]
  return /^(q:[^:]+:.+?)$/.test(key) ? key : ''
}

/**
 * 从 itemKey 提取月份段数组（无月份段返回空数组）。
 * @param {string} itemKey
 * @returns {string[]}
 */
function extractItemKeyMonths(itemKey) {
  const key = String(itemKey || '')
  const m = key.match(/^q:[^:]+:.+?:((?:\d{4}-\d{2})(?:\|\d{4}-\d{2})*)$/)
  if (!m) return []
  return m[1].split('|')
}
