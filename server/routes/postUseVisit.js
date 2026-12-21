import { requirePermission } from '../middleware.js'
import { hasPermission } from '../../src/domain/auth/permissions.js'
import { logAuditFromRequest } from '../audit.js'
import { META_KEY_POST_USE_VISITS } from '../../src/lib/postUseRating/visitRecords.js'
import { storageRepository } from '../storageRepository.js'
import { deleteAttachmentsForOwner } from '../postUseAttachmentRepository.js'
import { normalizePostUseActionIds, withPostUseActionIds } from '../../src/domain/postUseActions.js'

/** @param {import('fastify').FastifyRequest} request */
function assertEditRecordPermission(request, reply) {
  const user = request.user
  if (!user) {
    reply.code(401).send({ error: '未登录' })
    return false
  }
  if (!hasPermission(user.role, 'editRecord')) {
    reply.code(403).send({ error: '无权限执行此操作' })
    return false
  }
  return true
}

/**
 * meta 整包 read-modify-write，包内每条记录独立 updatedAt。
 * @param {string} id
 * @param {(record: any) => any | null} mutator
 * @returns {{ ok: boolean, record: null | any, changed?: boolean, reason?: 'not_found' | 'conflict' }}
 */
function mutateVisitRecord(id, mutator) {
  const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
  const recordList = Array.isArray(raw?.records) ? raw.records : []
  const idx = recordList.findIndex((item) => String(item?.id || '') === String(id))
  if (idx < 0) return { ok: false, record: null, reason: 'not_found' }
  const next = [...recordList]
  const updated = mutator(next[idx])
  if (updated === null) return { ok: false, record: null, reason: 'conflict' }
  if (updated === next[idx]) return { ok: true, record: next[idx], changed: false }
  next[idx] = updated
  storageRepository.putMeta(META_KEY_POST_USE_VISITS, {
    ...raw,
    updatedAt: new Date().toISOString(),
    records: next,
  })
  return { ok: true, record: next[idx], changed: true }
}

/**
 * 按来源记录 id 精确改写用后即评明细上的 customerVisitId（2026-12-18 设计 D22）。
 * 明细只存回访记录 id，不复制回访内容；展示时按 id 读回访记录。
 * 只动 customerVisitId 一个字段：存量明细自带的旧 customerVisit 快照不在这里摘除
 * （展示层保留「无 id 时读旧快照」回退，设计 D8）。
 * @param {string[]} recordIds 来源原始记录 id
 * @param {string} visitId 要写入的回访记录 id；传空串即摘除该字段
 * @returns {number} 实际改写的明细条数
 */
function assignCustomerVisitIdToRecords(recordIds, visitId) {
  const ids = [...new Set((recordIds || []).map((id) => String(id ?? '').trim()).filter(Boolean))]
  if (!ids.length) return 0
  const target = String(visitId ?? '').trim()
  const records = storageRepository.listRecordsByIds(ids, 'full')
  let changed = 0
  for (const record of records) {
    const current = String(record?.customerVisitId || '')
    if (current === target) continue
    const next = target ? { ...record, customerVisitId: target } : omitCustomerVisitId(record)
    storageRepository.putRecord(next)
    changed += 1
  }
  return changed
}

/** 摘除明细上的 customerVisitId（不改其他字段）。@param {Record<string, any>} record */
function omitCustomerVisitId(record) {
  if (!record || !('customerVisitId' in record)) return record
  const { customerVisitId: _removed, ...rest } = record
  return rest
}

/**
 * 删除回访记录时，摘掉明细上指向它的 customerVisitId（2026-12-18 设计 D22）。
 * 按 id 反查明细后逐条改写；只动 customerVisitId 一个字段，存量旧 customerVisit 快照不动。
 * @param {string} visitId 被删回访记录 id
 * @returns {number} 摘除的明细条数
 */
function detachCustomerVisitIdFromRecords(visitId) {
  const recordIds = storageRepository.listRecordIdsByCustomerVisitId(visitId)
  return assignCustomerVisitIdToRecords(recordIds, '')
}

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerPostUseVisitRoutes(app) {
  app.get('/api/post-use-visits', { preHandler: requirePermission('view') }, async (request) => {
    const q = /** @type {Record<string, string>} */ (request.query || {})
    const months = String(q.importMonth || '')
      .split('、')
      .map((m) => m.trim())
      .filter(Boolean)
    const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
    /** @type {any[]} */
    let records = Array.isArray(raw?.records) ? raw.records : []
    if (months.length) {
      const monthSet = new Set(months)
      records = records.filter((r) => monthSet.has(r?.importMonth || r?.visitMonth))
    }
    return { items: records.map((record) =>
      withPostUseActionIds(record, normalizePostUseActionIds(record.actionIds, record.actionId))) }
  })

  // 2026-11-05 状态派生链路：evaluationSubmitted 标记评估是否完结提交（暂存=false / 提交=true）；
  // 评估状态 = 评估空→待评估、非空未提交→评估中、已提交→已评估（提醒引擎与列表派生同口径）。
  // 按实际变化记录人工编辑域。清空也是人工编辑；未变化的表单值不应占用导入保护。
  app.patch('/api/post-use-visits/:id', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const { id } = /** @type {{ id: string }} */ (request.params)
    const body = /** @type {{ internalEvaluationDetail?: string, internalConclusion?: string, remark?: string, assigneeName?: string, actionId?: string, evaluationSubmitted?: boolean, baseUpdatedAt?: string }} */ (
      request.body || {}
    )

    const result = mutateVisitRecord(id, (record) => {
      const baseUpdatedAt = String(body.baseUpdatedAt || '').trim()
      if (baseUpdatedAt && String(record?.updatedAt || '') !== baseUpdatedAt) {
        return null
      }
      const now = new Date().toISOString()
      const next = { ...record }
      const manualEdited = new Set(Array.isArray(record?.manualEditedFields) ? record.manualEditedFields : [])
      const editInfo = { ...(record?.fieldEditMeta || {}) }
      const editor = {
        userId: request.user.id,
        username: request.user.username,
        displayName: request.user.displayName || '',
        editedAt: now,
      }
      let changed = false
      const evaluation = typeof body.internalEvaluationDetail === 'string'
        ? body.internalEvaluationDetail
        : typeof body.internalConclusion === 'string' ? body.internalConclusion : null
      if (evaluation !== null) {
        const previous = String(record?.internalEvaluationDetail || record?.internalConclusion || '')
        next.internalEvaluationDetail = evaluation
        next.internalConclusion = evaluation
        if (evaluation !== previous) {
          manualEdited.add('internalEvaluation')
          editInfo.internalEvaluation = editor
          changed = true
        }
      }
      if (typeof body.evaluationSubmitted === 'boolean') {
        next.evaluationSubmitted = body.evaluationSubmitted
        if (body.evaluationSubmitted !== Boolean(record?.evaluationSubmitted)) {
          manualEdited.add('internalEvaluation')
          editInfo.internalEvaluation = editor
          changed = true
        }
      }
      for (const field of ['remark', 'assigneeName']) {
        if (typeof body[field] !== 'string') continue
        if (body[field] === String(record?.[field] || '')) continue
        next[field] = body[field]
        manualEdited.add(field)
        editInfo[field] = editor
        changed = true
      }
      // 旧单条接口继续可用；新抽屉通过增量接口维护多条关联。
      if (typeof body.actionId === 'string') {
        const currentIds = normalizePostUseActionIds(record.actionIds, record.actionId)
        const replacement = body.actionId.trim()
        const nextIds = replacement
          ? [replacement, ...currentIds.slice(1).filter((id) => id !== replacement)]
          : currentIds.slice(1)
        if (nextIds.join('\0') !== currentIds.join('\0')) {
          Object.assign(next, withPostUseActionIds(next, nextIds))
          manualEdited.add('actionIds')
          manualEdited.add('actionId')
          editInfo.actionIds = editor
          editInfo.actionId = editor
          changed = true
        }
      }
      if (!changed) return record
      next.manualEditedFields = [...manualEdited]
      next.fieldEditMeta = editInfo
      next.updatedAt = now
      return next
    })

    if (result.reason === 'conflict') {
      reply.code(409)
      return { error: '记录已被他人更新，请刷新后重试' }
    }
    if (!result.ok) {
      reply.code(404)
      return { error: '记录不存在' }
    }

    // 2026-12-18 设计 D22：明细只存回访记录 id，展示时按 id 读回访记录——
    // 编辑后不再回写 records 表的 customerVisit 快照（旧快照保持原样，仅作存量回退显示）。
    logAuditFromRequest(request, 'post_use_visit.update', {
      id,
      fields: Object.keys(body).filter((k) => k !== 'baseUpdatedAt'),
    })
    // 11-23 拍板：抽屉保存尾部自动刷新 LLM 关联判定（失败静默不阻塞保存主流程；
    // 人工修正保护在共享层——verdictSource='manual' 不覆盖）。
    let autoJudged = null
    try {
      const { autoJudgeIssueLinks } = await import('../issueLinkAutoJudge.js')
      autoJudged = await autoJudgeIssueLinks({
        sourceType: 'visit', sourceId: id,
        updatedBy: request.user?.username || '',
      })
    } catch (err) {
      request.log.warn({ err }, 'post-use-visit save auto-judge failed')
    }
    return { item: result.record, autoJudged }
  })

  // 2026-11-10 需求（用户拍板）：建议回访清单勾选行导出/发送成功 → 同步写入回访 tab（预导入态）。
  // visitResult/内部评估/经办人 初始为空（待后续导入补充）。
  // 2026-12-18 设计 D17/D19/D21：一条清单条目一条回访记录。查重按 sourceItemKey + 月份，且只在
  // 双方都有 sourceItemKey 时比较（落地前的旧记录没有该字段，不算重复）；id 由四项算出（D21）。
  app.post('/api/post-use-visits/batch', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const body = /** @type {{ items?: Array<Record<string, unknown>> }} */ (request.body || {})
    const items = Array.isArray(body.items) ? body.items : []
    if (!items.length) {
      reply.code(400)
      return { error: '请至少提交一条记录' }
    }

    const { stableVisitRecordId, buildCustomerKey } = await import(
      '../../src/lib/postUseRating/customerVisitImport.js'
    )
    const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
    const recordList = Array.isArray(raw?.records) ? raw.records : []
    const now = new Date().toISOString()
    /** @type {any[]} */
    const created = []
    /** @type {Array<{ record: any, visitId: string }>} 本批需要写明细 id 的条目（新建取新 id，查重跳过取已存在记录 id） */
    const toLink = []
    const nextRecords = [...recordList]
    for (const rawItem of items) {
      const visitMonth = String(rawItem?.visitMonth || '').trim()
      const productName = String(rawItem?.productName || '').trim()
      const customerName = String(rawItem?.customerName || '').trim()
      const customerCode = String(rawItem?.customerCode || '').trim()
      if (!visitMonth || !productName || (!customerName && !customerCode)) continue
      const customerKey = buildCustomerKey({ customerName, customerCode })
      const sourceItemKey = String(rawItem?.sourceItemKey || '').trim()
      const sourceRecordIds = Array.isArray(rawItem?.sourceRecordIds)
        ? rawItem.sourceRecordIds.map((id) => String(id ?? '').trim()).filter(Boolean)
        : []
      const id = stableVisitRecordId(visitMonth, productName, customerKey, sourceItemKey)
      // 查重：sourceItemKey + 月份都相同才算重复，且双方都有 sourceItemKey 时才比较。
      // 旧记录（无 sourceItemKey）与新记录不算重复——同一条清单条目再次发送会新增一条（设计 §3.6）。
      const existingRecord = sourceItemKey
        ? nextRecords.find(
            (record) =>
              String(record?.sourceItemKey || '').trim() === sourceItemKey &&
              String(record?.importMonth || record?.visitMonth || '') === visitMonth,
          )
        : undefined
      if (existingRecord) {
        // D22：记录已存在（查重跳过）时，明细上的 id 指向已存在的那条记录
        toLink.push({ visitId: String(existingRecord.id || ''), sourceRecordIds })
        continue
      }
      const record = {
        id,
        visitMonth,
        importMonth: visitMonth,
        productName,
        customerName,
        customerCode,
        groupName: '',
        loginAccountName: '',
        // D19.1：投诉回访条目的原工单编号（「相应投诉工单」）；官网/短信条目为空串
        originalTicketId: String(rawItem?.originalTicketId || '').trim(),
        feedbackSummary: '',
        // 2026-11-10 拍板：客户反馈列带入清单行的客户反馈内容（与导出待省代表回访表同款文本）；
        // 2026-12-19 设计 §3.8 D19.3：导入回访结果时保留原值——Excel「客户反馈」列不读，不覆盖
        userFeedbackText: String(rawItem?.customerFeedback || '').trim(),
        assigneeName: '',
        scoreSource: '',
        // D19：对应的清单条目键（只用于查重与导入时查找记录，界面不显示）
        sourceItemKey,
        // D9：来源原始记录 id（清单条目的入选记录）
        sourceRecordIds,
        ratingText: '',
        userInfo: [customerName, customerCode].filter(Boolean).join(' / '),
        userInfoDetail: [customerName, customerCode].filter(Boolean).join(' / '),
        visitResult: '',
        visitFeedbackDetail: '',
        internalConclusion: '',
        internalEvaluationDetail: '',
        evaluationSubmitted: false,
        remark: '',
        jiraId: '',
        dispatchPreloadedAt: now,
        updatedAt: now,
      }
      nextRecords.push(record)
      created.push(record)
      toLink.push({ visitId: id, sourceRecordIds })
    }
    if (created.length) {
      storageRepository.putMeta(META_KEY_POST_USE_VISITS, {
        ...raw,
        updatedAt: now,
        records: nextRecords,
      })
    }
    // D22：把回访记录 id 写到来源明细的 customerVisitId 上（新建与查重跳过都写，
    // 保证重复提交后明细上的 id 不变）。三类清单条目都写；写入失败不阻断预导入主流程。
    let linkedRecords = 0
    let linkError = null
    try {
      for (const entry of toLink) {
        if (!entry.visitId) continue
        linkedRecords += assignCustomerVisitIdToRecords(entry.sourceRecordIds, entry.visitId)
      }
    } catch (err) {
      linkError = String(err?.message || err)
      request.log.warn({ err }, 'post_use_visit batch link customerVisitId failed')
    }
    logAuditFromRequest(request, 'post_use_visit.batch_preload', {
      requested: items.length,
      created: created.length,
      linkedRecords,
      linkError,
    })
    return { created: created.map((record) => record.id), items: created, linkedRecords, linkError }
  })

  // 2026-11-10 需求③（用户拍板，常驻功能）：删除回访记录（权限对齐产品部回溯 tab = editRecord）。
  // 联动（生命周期联动纪律——删除源实体时派生状态同步清理）：
  //   ① records 表挂接的 customerVisit 快照摘除（防幽灵挂载）
  //   ② 建议回访清单"已纳入"dispatch 标记删除（清单恢复勾选模式）
  //   ③ decisions 勾选 needCustomerVisit 重置为 false（恢复未勾选态）
  app.delete('/api/post-use-visits/:id', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const { id } = /** @type {{ id: string }} */ (request.params)

    const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
    const recordList = Array.isArray(raw?.records) ? raw.records : []
    const target = recordList.find((item) => String(item?.id || '') === String(id))
    if (!target) {
      reply.code(404)
      return { error: '记录不存在' }
    }

    const nextRecords = recordList.filter((item) => String(item?.id || '') !== String(id))
    storageRepository.putMeta(META_KEY_POST_USE_VISITS, {
      ...raw,
      updatedAt: new Date().toISOString(),
      records: nextRecords,
    })

    const month = String(target.importMonth || target.visitMonth || '')
    const productName = String(target.productName || '').trim()
    const customerCode = String(target.customerCode || '').trim()
    const customerName = String(target.customerName || '').trim()

    // 联动 ①：按 id 摘除明细上的 customerVisitId（2026-12-18 设计 D22：明细只存 id，
    // 不再按「月+产品+客户」匹配 customerVisit 快照——同身份另一条清单条目的明细不受影响）。
    // 存量明细上的旧 customerVisit 快照按设计保持原样，不在这里摘除。
    const detached = detachCustomerVisitIdFromRecords(String(target.id || ''))

    // 联动 ②③：清单 dispatch 标记清理 + decisions 勾选重置
    // 2026-11-10 复盘补丁：联动失败错误外显（linkageError）而非只 log——吞错会让
    // "联动不生效"表现为成功响应里的 0（本次测试踩坑：解构 undefined 被吞成 cleared=0）
    // 2026-12-18 设计 D19（D6）：被删记录带 sourceItemKey 时只清这一条清单条目自己的标记与勾选
    const sourceItemKey = String(target.sourceItemKey || '')
    let clearedDispatch = 0
    let clearedDecisions = 0
    let linkageError = null
    try {
      const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
      clearedDecisions = postUseJiraRepository.clearVisitDecisionsForDeletedVisit({ month, productName, customerCode, customerName, sourceItemKey })
      const { postUseVisitDispatchRepository } = await import('../postUseVisitDispatchRepository.js')
      clearedDispatch = postUseVisitDispatchRepository.deleteByIdentity({ month, productName, customerCode, customerName, sourceItemKey })
    } catch (err) {
      linkageError = String(err?.message || err)
      request.log.warn({ err, visitId: id }, 'post_use_visit delete linkage failed')
    }
    try {
      deleteAttachmentsForOwner('visit', id)
    } catch (err) {
      linkageError = [linkageError, '附件清理失败：' + String(err?.message || err)].filter(Boolean).join('；')
      request.log.warn({ err, visitId: id }, 'post_use_visit attachment cleanup failed')
    }

    logAuditFromRequest(request, 'post_use_visit.delete', {
      id,
      month,
      productName,
      customer: customerCode || customerName,
      detachedSnapshots: detached,
      clearedDispatch,
      clearedDecisions,
      linkageError,
    })
    return { ok: true, id, detached, clearedDispatch, clearedDecisions, linkageError }
  })

  // 批量删除（2026-11-10 用户拍板：与产品部回溯 tab 同款批量操作；单行删除按钮已去除）
  app.post('/api/post-use-visits/batch-delete', async (request, reply) => {
    if (!assertEditRecordPermission(request, reply)) return
    const body = /** @type {{ ids?: string[] }} */ (request.body || {})
    const ids = Array.isArray(body.ids) ? body.ids.map((id) => String(id || '').trim()).filter(Boolean) : []
    if (!ids.length) {
      reply.code(400)
      return { error: '请选择要删除的记录' }
    }

    const raw = storageRepository.getMeta(META_KEY_POST_USE_VISITS)
    const recordList = Array.isArray(raw?.records) ? raw.records : []
    const targets = recordList.filter((item) => ids.includes(String(item?.id || '')))
    if (!targets.length) {
      reply.code(404)
      return { error: '记录不存在' }
    }

    const idSet = new Set(targets.map((item) => String(item?.id || '')))
    storageRepository.putMeta(META_KEY_POST_USE_VISITS, {
      ...raw,
      updatedAt: new Date().toISOString(),
      records: recordList.filter((item) => !idSet.has(String(item?.id || ''))),
    })

    let detached = 0
    let clearedDispatch = 0
    let clearedDecisions = 0
    let linkageError = null
    try {
      const { postUseJiraRepository } = await import('../postUseJiraRepository.js')
      const { postUseVisitDispatchRepository } = await import('../postUseVisitDispatchRepository.js')
      for (const target of targets) {
        const month = String(target.importMonth || target.visitMonth || '')
        const productName = String(target.productName || '').trim()
        const customerCode = String(target.customerCode || '').trim()
        const customerName = String(target.customerName || '').trim()
        // 联动 ①：按 id 摘除明细上的 customerVisitId（D22）；不再按「月+产品+客户」匹配快照
        detached += detachCustomerVisitIdFromRecords(String(target.id || ''))
        // 联动 ②③：带 sourceItemKey 时只清这一条清单条目自己的标记与勾选（D6）
        const sourceItemKey = String(target.sourceItemKey || '')
        clearedDecisions += postUseJiraRepository.clearVisitDecisionsForDeletedVisit({ month, productName, customerCode, customerName, sourceItemKey })
        clearedDispatch += postUseVisitDispatchRepository.deleteByIdentity({ month, productName, customerCode, customerName, sourceItemKey })
      }
    } catch (err) {
      linkageError = String(err?.message || err)
      request.log.warn({ err }, 'post_use_visit batch delete linkage failed')
    }
    for (const target of targets) {
      try {
        deleteAttachmentsForOwner('visit', String(target.id))
      } catch (err) {
        linkageError = [linkageError, '附件清理失败：' + String(err?.message || err)].filter(Boolean).join('；')
        request.log.warn({ err, visitId: target.id }, 'post_use_visit batch attachment cleanup failed')
      }
    }

    logAuditFromRequest(request, 'post_use_visit.batch_delete', {
      count: targets.length,
      detachedSnapshots: detached,
      clearedDispatch,
      clearedDecisions,
      linkageError,
    })
    return { deleted: targets.length, detached, clearedDispatch, clearedDecisions, linkageError }
  })
}
