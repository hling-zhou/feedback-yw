/**
 * 竞对保障·数据不一致清理——路由层（设计 §3.2 路由清单 + §7.1 提醒设置补充）。
 *
 * 权限判据（07 判据表 + 12-10 用户拍板收紧）：
 * - 处理反馈 = 业务记录一次性处理 → editRecord（先例：巡检失败组处理反馈）
 * - 拉取/导入/清空 = 数据入口动作 → requireAdmin（12-10 拍板：与一键清空同款，其他角色不可见；
 *   例外：IMAP 配置/关注账号/提醒设置仍为配置资产 → manageTags）
 * - 重置后门 → requireAdmin（项目硬编码惯例）
 *
 * 形态对齐 patrolEmailIngestion.route.js 先例：脱敏回显、审计、POST/PUT body 白名单。
 */
import { requirePermission, requireAdmin } from '../middleware.js'
import { logAuditFromRequest } from '../audit.js'
import {
  DIRTY_RAW_COLUMN_ORDER,
  EXPORT_DIRTY_COLUMNS,
  PRIORITY_EXPORT_LABEL,
  applyDirtyAssessImport,
  buildDirtyStats,
  clearDirtyRecords,
  confirmDirtyRecordCleaned,
  getDirtyRecord,
  listDirtyRecords,
  listDirtyExportRows,
  listUnmappedDirtyTypes,
  markDirtyRecordAssess,
  markDirtyRecordStatus,
  readDirtyEmailConfig,
  readDirtyLatestPushedAt,
  readDirtyReportConfig,
  readDirtyTypeProductMap,
  readDirtyWatchedAccounts,
  resetDirtyRecordToPending,
  saveDirtyEmailConfig,
  saveDirtyReportConfig,
  saveDirtyTypeProductMap,
  saveDirtyWatchedAccounts,
  validateDirtyTypeProductMap,
} from '../dirtyDataRepository.js'
import {
  readDirtyIngestionState,
  runDirtyDataEmailIngestion,
  parseDirtyXlsx,
} from '../dirtyDataEmailIngestion.js'
import {
  readDirtyReportState,
  sendDirtyReport,
} from '../dirtyDataReportScheduler.js'
import { insertDirtyRecords } from '../dirtyDataRepository.js'
import { logAudit } from '../audit.js'

/** 处理状态白名单（不可改判状态机的三态，pending 不可直接 PATCH）。 */
const DIRTY_FEEDBACK_STATUSES = /** @type {const} */ (['ignored', 'cleaned', 'uncleanable'])

/** xlsx 导入文件大小上限（对齐巡检邮件附件同量级，防超大附件炸内存）。 */
const DIRTY_IMPORT_MAX_BYTES = 20 * 1024 * 1024

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerDirtyDataRoutes(app) {
  // ============================================================ 查询（view）
  app.get('/api/dirty-data/records', { preHandler: requirePermission('view') }, async (request) => {
    const q = /** @type {Record<string, string>} */ (request.query || {})
    return listDirtyRecords({
      product: q.product,
      status: q.status,
      priority: q.priority,
      recurring: q.recurring,
      page: Number(q.page) || 1,
      pageSize: Number(q.pageSize) || 20,
      search: {
        type: String(q.search_type || '').trim() || undefined,
        resid: String(q.search_resid || '').trim() || undefined,
        userName: String(q.search_user_name || '').trim() || undefined,
      },
    })
  })

  app.get('/api/dirty-data/records/:id', { preHandler: requirePermission('view') }, async (request, reply) => {
    const { id } = /** @type {{ id: string }} */ (request.params)
    const record = getDirtyRecord(Number(id))
    if (!record) return reply.code(404).send({ error: '记录不存在' })
    return { record }
  })

  app.get('/api/dirty-data/stats', { preHandler: requirePermission('view') }, async () => {
    const stats = buildDirtyStats()
    // 页头双时间（12-17 拍板）：latestPushedAt = 最近新增记录入库时间（MAX pushed_at，只在新记录入库时变化）；
    // lastFetchAt = 最近一次拉取完成时间（取自拉取状态 meta，与新增条数无关——全部重复/全部被过滤也会更新）。
    // 两者并列展示：「拉取正常但无新增」一眼可辨，不再被误读为「数据停在几天前」。
    const ingestionState = readDirtyIngestionState()
    return {
      stats,
      latestPushedAt: readDirtyLatestPushedAt(),
      lastFetchAt: ingestionState?.lastFetchAt || '',
      lastFetchResult: ingestionState?.lastResult || '',
    }
  })

  // ============================================================ 导出 xlsx（12-10 拍板 a：产品 tab 全量；view 即可导）
  app.get('/api/dirty-data/export', { preHandler: requirePermission('view') }, async (request, reply) => {
    const q = /** @type {Record<string, string>} */ (request.query || {})
    const product = String(q.product || '').trim() || '全部'
    const data = listDirtyExportRows({ product })
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()
    // 列序真源 EXPORT_DIRTY_COLUMNS；raw 缺列按空串（与导入"列缺失按空值"对称）
    const CELL_TEXT_LIMIT = 32767
    const cell = (v) => {
      if (v === null || v === undefined) return ''
      const s = typeof v === 'string' ? v : String(v)
      return s.length > CELL_TEXT_LIMIT ? s.slice(0, CELL_TEXT_LIMIT) : s
    }
    const aoa = [
      EXPORT_DIRTY_COLUMNS,
      ...data.map((r) => [
        PRIORITY_EXPORT_LABEL[r.priority] || r.priority,
        r.phase,
        ...DIRTY_RAW_COLUMN_ORDER.map((k) => cell(r.raw[k])),
      ]),
    ]
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), '脏数据')
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
    // 文件名日期=本地日期拼串（禁 toISOString——11-21 时区坑：CST 00:00-08:00 会标成昨天）
    const now = new Date()
    const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const filename = encodeURIComponent(`竞对脏数据_${product}_${localToday}.xlsx`)
    logAuditFromRequest(request, 'competitor_dirty.export', { product, count: data.length })
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${filename}`)
      .send(buf)
  })

  // ============================================================ 处理反馈（editRecord；12-09 五态流程：须先评估纳入）
  app.patch(
    '/api/dirty-data/records/:id/status',
    { preHandler: requirePermission('editRecord') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const body = /** @type {{ status?: string, note?: string }} */ (request.body || {})
      if (!/** @type {any} */ (DIRTY_FEEDBACK_STATUSES).includes(body.status)) {
        return reply.code(400).send({ error: 'status 仅支持 ignored / cleaned / uncleanable' })
      }
      // uncleanable 必填备注（12-09 拍板）；cleaned 预填默认文案在前端，可留空
      const note = String(body.note ?? '').trim()
      if (body.status === 'uncleanable' && !note) {
        return reply.code(400).send({ error: '无法清理必须填写备注（原因）' })
      }
      const updated = markDirtyRecordStatus(Number(id), /** @type {any} */ (body.status), request.user?.username || '', { note })
      if (!updated) {
        const record = getDirtyRecord(Number(id))
        if (!record) return reply.code(404).send({ error: '记录不存在' })
        // 待清理（已纳入）才可反馈结果——未评估行拒绝（12-09 两阶段串行拍板）
        if (record.status === 'pending' && !record.assess_decision) {
          return reply.code(409).send({ error: '该记录尚未评估，请先在评估区提交「纳入清理」' })
        }
        return reply.code(409).send({ error: `该记录已反馈为「${record.status}」，不可改判；如需修正请联系管理员重置` })
      }
      logAuditFromRequest(request, 'competitor_dirty.record_status_update', {
        id: Number(id), status: body.status, note,
      })
      return { record: getDirtyRecord(Number(id)) }
    },
  )

  // ============================================================ 评估提交（editRecord；12-09 五态流程）
  app.patch(
    '/api/dirty-data/records/:id/assess',
    { preHandler: requirePermission('editRecord') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const body = /** @type {{ decision?: string, note?: string }} */ (request.body || {})
      if (body.decision !== 'include' && body.decision !== 'ignore') {
        return reply.code(400).send({ error: 'decision 仅支持 include（纳入清理）/ ignore（不予清理）' })
      }
      // 不予清理必填备注（12-09 拍板）；纳入清理默认文案在前端，可留空
      const note = String(body.note ?? '').trim()
      if (body.decision === 'ignore' && !note) {
        return reply.code(400).send({ error: '不予清理必须填写备注（不清理的原因）' })
      }
      const updated = markDirtyRecordAssess(Number(id), { decision: body.decision, note }, request.user?.username || '')
      if (!updated) {
        const record = getDirtyRecord(Number(id))
        if (!record) return reply.code(404).send({ error: '记录不存在' })
        return reply.code(409).send({ error: '该记录不可评估：已评估或已反馈结果；如需修正请联系管理员重置' })
      }
      logAuditFromRequest(request, 'competitor_dirty.record_assess', {
        id: Number(id), decision: body.decision, note,
      })
      return { record: getDirtyRecord(Number(id)) }
    },
  )

  // ============================================================ 确认已清理（editRecord；12-17 拍板 D2：复现警示唯一清除出口）
  app.post(
    '/api/dirty-data/records/:id/confirm-cleaned',
    { preHandler: requirePermission('editRecord') },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const updated = confirmDirtyRecordCleaned(Number(id), request.user?.username || '')
      if (!updated) {
        const record = getDirtyRecord(Number(id))
        if (!record) return reply.code(404).send({ error: '记录不存在' })
        return reply.code(409).send({ error: '该记录当前无复现警示，可能已被他人确认' })
      }
      logAuditFromRequest(request, 'competitor_dirty.record_confirm_cleaned', { id: Number(id) })
      return { record: getDirtyRecord(Number(id)) }
    },
  )

  // ============================================================ admin 重置后门
  app.post(
    '/api/dirty-data/records/:id/reset',
    { preHandler: requireAdmin() },
    async (request, reply) => {
      const { id } = /** @type {{ id: string }} */ (request.params)
      const reset = resetDirtyRecordToPending(Number(id))
      if (!reset) {
        const record = getDirtyRecord(Number(id))
        if (!record) return reply.code(404).send({ error: '记录不存在' })
        return reply.code(409).send({ error: '该记录已是待处理状态，无需重置' })
      }
      logAuditFromRequest(request, 'competitor_dirty.record_reset', { id: Number(id) })
      return { record: getDirtyRecord(Number(id)) }
    },
  )

  // ============================================================ admin 一键清空（12-09 拍板：数据乱了重来）
  app.post('/api/dirty-data/clear-all', { preHandler: requireAdmin() }, async (request) => {
    const result = clearDirtyRecords()
    logAuditFromRequest(request, 'competitor_dirty.clear_all', { deleted: result.deleted })
    return result
  })

  // ============================================================ 邮件拉取（manageTags）
  app.get('/api/dirty-data/email-status', { preHandler: requirePermission('view') }, async () => {
    const c = readDirtyEmailConfig()
    return {
      enabled: c.enabled,
      state: readDirtyIngestionState(),
    }
  })

  app.post('/api/dirty-data/email-ingestion/fetch', { preHandler: requireAdmin() }, async (request, reply) => {
    const body = /** @type {{ force?: boolean }} */ (request.body || {})
    const result = await runDirtyDataEmailIngestion({ trigger: 'manual', force: body.force === true })
    logAuditFromRequest(request, 'competitor_dirty.email_fetch', {
      trigger: 'manual', force: body.force === true,
      inserted: result.totalInserted, skipped: result.totalSkipped, matchedMails: result.matchedMails,
      recurring: result.totalRecurring || 0,
    })
    return result
  })

  // ============================================================ IMAP 配置（manageTags；GET 脱敏 view）
  app.get('/api/dirty-data/email-config', { preHandler: requirePermission('view') }, async () => {
    const c = readDirtyEmailConfig()
    return {
      enabled: c.enabled,
      imapHost: c.imapHost,
      imapPort: c.imapPort,
      imapTls: c.imapTls,
      imapUser: c.imapUser.replace(/^(.).*(@.*)$/, '$1***$2'),
      subjectKeyword: c.subjectKeyword,
      authCodeConfigured: Boolean(c.imapAuthCode),
    }
  })

  app.post('/api/dirty-data/email-config', { preHandler: requirePermission('manageTags') }, async (request, reply) => {
    const body = /** @type {{ enabled?: boolean, imapHost?: string, imapPort?: number, imapTls?: boolean, imapUser?: string, imapAuthCode?: string, subjectKeyword?: string }} */ (request.body || {})
    const prev = readDirtyEmailConfig()
    const next = {
      ...prev,
      enabled: body.enabled === true,
      imapHost: typeof body.imapHost === 'string' && body.imapHost.trim() ? body.imapHost.trim() : prev.imapHost,
      imapPort: Number(body.imapPort) > 0 ? Number(body.imapPort) : prev.imapPort,
      imapTls: body.imapTls !== false,
      // 掩码值防回存（12-09 实证：GET 脱敏回显被表单回填后原样保存，把 z***@cmss 掩码覆盖了真用户名 → 454 登录失败）：
      // 值含 ***（GET 回显掩码形态）视为「未修改」，保留库内原值——对齐授权码「留空保留」先例
      imapUser: typeof body.imapUser === 'string' && body.imapUser.trim() && !body.imapUser.includes('***')
        ? body.imapUser.trim() : prev.imapUser,
      // 授权码：填写则更新，留空/不传则保留原值（对齐巡检 PUT config 先例）
      imapAuthCode: typeof body.imapAuthCode === 'string' && body.imapAuthCode.trim() ? body.imapAuthCode.trim() : prev.imapAuthCode,
      subjectKeyword: typeof body.subjectKeyword === 'string' && body.subjectKeyword.trim() ? body.subjectKeyword.trim() : prev.subjectKeyword,
    }
    saveDirtyEmailConfig(next)
    logAuditFromRequest(request, 'competitor_dirty.email_config_update', {
      enabledChanged: prev.enabled !== next.enabled,
      hostChanged: prev.imapHost !== next.imapHost,
      authCodeChanged: next.imapAuthCode !== prev.imapAuthCode,
      subjectKeyword: next.subjectKeyword,
    })
    return {
      config: {
        enabled: next.enabled,
        imapHost: next.imapHost,
        imapPort: next.imapPort,
        imapTls: next.imapTls,
        imapUser: next.imapUser.replace(/^(.).*(@.*)$/, '$1***$2'),
        subjectKeyword: next.subjectKeyword,
        authCodeConfigured: Boolean(next.imapAuthCode),
      },
    }
  })

  // ============================================================ 关注账号（manageTags）
  app.get('/api/dirty-data/watched-accounts', { preHandler: requirePermission('view') }, async () => {
    return readDirtyWatchedAccounts()
  })

  app.post('/api/dirty-data/watched-accounts', { preHandler: requirePermission('manageTags') }, async (request) => {
    const body = /** @type {{ high?: string[], medium?: string[], low?: string[] }} */ (request.body || {})
    const prev = readDirtyWatchedAccounts()
    const next = {
      high: Array.isArray(body.high) ? body.high.map(String) : prev.high,
      medium: Array.isArray(body.medium) ? body.medium.map(String) : prev.medium,
      low: Array.isArray(body.low) ? body.low.map(String) : prev.low,
    }
    saveDirtyWatchedAccounts(next)
    logAuditFromRequest(request, 'competitor_dirty.watched_accounts_update', {
      highCount: next.high.length, mediumCount: next.medium.length, lowCount: next.low.length,
    })
    return next
  })

  // ============================================================ 类型→产品映射（manageTags）
  // 读：默认返回 { 类型: 产品 } 原形态（向后兼容）；带 ?withUnmapped=1 时返回
  // { map, unmappedTypes:[{type,count}] }，供「产品映射」弹窗列出实际出现但未归类的类型。
  // 不直接往原对象里加字段——字段名会被当成一个"类型"，且与 readDirtyTypeProductMap 的返回形态混用。
  app.get('/api/dirty-data/type-product-map', { preHandler: requirePermission('view') }, async (request) => {
    const query = /** @type {{ withUnmapped?: string }} */ (request.query || {})
    if (query.withUnmapped !== '1') return readDirtyTypeProductMap()
    return { map: readDirtyTypeProductMap(), unmappedTypes: listUnmappedDirtyTypes() }
  })

  app.post('/api/dirty-data/type-product-map', { preHandler: requirePermission('manageTags') }, async (request, reply) => {
    const body = /** @type {Record<string, string>} */ (request.body || {})
    // 过滤掉版本类保留键（meta 存储自带 version/updatedAt，读取端已剥）；产品名去首尾空白后存储
    const clean = {}
    for (const [k, v] of Object.entries(body)) {
      if (k === 'version' || k === 'updatedAt') continue
      if (typeof v === 'string') clean[k] = v.trim()
    }
    // 服务端校验（规则 26）：未选产品 / 产品不在固定三项内 → 400
    const errors = validateDirtyTypeProductMap(clean)
    if (errors.length > 0) {
      return reply.code(400).send({ error: errors.join('；') })
    }
    saveDirtyTypeProductMap(clean)
    logAuditFromRequest(request, 'competitor_dirty.type_product_map_update', { entries: Object.keys(clean).length })
    return readDirtyTypeProductMap()
  })

  // ============================================================ 提醒设置（§7.1：enabled/收件组/通道/includeQuiet + 发送测试）
  app.get('/api/dirty-data/report-config', { preHandler: requirePermission('view') }, async () => {
    return {
      config: readDirtyReportConfig(),
      state: readDirtyReportState(),
    }
  })

  app.post('/api/dirty-data/report-config', { preHandler: requirePermission('manageTags') }, async (request) => {
    const body = /** @type {{ enabled?: boolean, groupIds?: string[], channelId?: string, includeQuiet?: boolean }} */ (request.body || {})
    const prev = readDirtyReportConfig()
    const next = {
      enabled: body.enabled === true,
      groupIds: Array.isArray(body.groupIds) ? body.groupIds.map(String) : prev.groupIds,
      channelId: typeof body.channelId === 'string' ? body.channelId : prev.channelId,
      includeQuiet: body.includeQuiet !== false,
    }
    saveDirtyReportConfig(next)
    logAuditFromRequest(request, 'competitor_dirty.report_config_update', {
      enabledChanged: prev.enabled !== next.enabled,
      groupCount: next.groupIds.length,
      channelId: next.channelId,
      includeQuiet: next.includeQuiet,
    })
    return { config: readDirtyReportConfig() }
  })

  app.post('/api/dirty-data/report-config/send-test', { preHandler: requirePermission('manageTags') }, async (request) => {
    const result = await sendDirtyReport({ trigger: 'manual' })
    logAuditFromRequest(request, 'competitor_dirty.report_send_test', {
      ok: result.ok, skipped: result.skipped, error: result.error,
    })
    return result
  })

  // ============================================================ Excel 手动上传导入（import；00:21 拍板备用通道）
  app.post(
    '/api/dirty-data/import',
    { preHandler: requireAdmin(), bodyLimit: DIRTY_IMPORT_MAX_BYTES },
    async (request, reply) => {
      // base64 xlsx（对齐项目 bodyLimit JSON 形态，免 multipart 依赖——前端 XLSX.read 同包解析上传）
      const body = /** @type {{ fileBase64?: string, filename?: string }} */ (request.body || {})
      if (typeof body.fileBase64 !== 'string' || !body.fileBase64) {
        return reply.code(400).send({ error: '缺少 fileBase64（xlsx 文件 base64）' })
      }
      const buffer = Buffer.from(body.fileBase64, 'base64')
      if (buffer.length === 0) return reply.code(400).send({ error: '文件内容为空' })
      if (buffer.length > DIRTY_IMPORT_MAX_BYTES) {
        return reply.code(400).send({ error: `文件超过 ${Math.round(DIRTY_IMPORT_MAX_BYTES / 1024 / 1024)}MB 上限` })
      }
      if (!/\.xlsx?$/i.test(String(body.filename || ''))) {
        return reply.code(400).send({ error: '仅支持 xlsx 文件' })
      }
      const records = await parseDirtyXlsx(buffer)
      if (records.length === 0) return reply.code(400).send({ error: '未解析到数据行（首 sheet 为空）' })
      const result = insertDirtyRecords(records, {
        pushedAt: new Date().toISOString(),
        trigger: 'manual_upload',
      })
      logAudit({
        username: request.user?.username || 'unknown',
        action: 'competitor_dirty.manual_import',
        detail: {
          filename: String(body.filename || ''), trigger: 'manual_upload',
          inserted: result.inserted, skipped: result.skipped, recurring: result.recurring || 0, total: result.total,
        },
      })
      return result
    },
  )

  // ============================================================ 评估回传导入（12-09：BCOP 同事在 excel 填评估列回传）
  app.post(
    '/api/dirty-data/assess-import',
    { preHandler: requirePermission('editRecord') },
    async (request, reply) => {
      const body = /** @type {{ fileBase64?: string, filename?: string }} */ (request.body || {})
      if (typeof body.fileBase64 !== 'string' || !body.fileBase64) {
        return reply.code(400).send({ error: '缺少 fileBase64（xlsx 文件 base64）' })
      }
      const buffer = Buffer.from(body.fileBase64, 'base64')
      if (buffer.length === 0) return reply.code(400).send({ error: '文件内容为空' })
      if (buffer.length > DIRTY_IMPORT_MAX_BYTES) {
        return reply.code(400).send({ error: `文件超过 ${Math.round(DIRTY_IMPORT_MAX_BYTES / 1024 / 1024)}MB 上限` })
      }
      const records = await parseDirtyXlsx(buffer)
      if (records.length === 0) return reply.code(400).send({ error: '未解析到数据行（首 sheet 为空）' })

      // 值归一（12-09 实物定标：BCOP 回传形如「是，需要账号负责人授权」——前缀决策 + 逗号后备注）：
      // 是/是，xxx → include（xxx 进备注）；否/否，xxx → ignore（xxx 进备注，路由层必填校验）；
      // 结果层值（已清理/无法清理）拒收——结果须页面人工反馈
      const parseAssessCell = (v) => {
        const s = String(v ?? '').trim()
        if (!s) return { decision: '' }
        if (/^是[，,]?\s*/.test(s) || /^(纳入清理|需要清理|要清理|需要)$/i.test(s)) {
          return { decision: 'include', note: s.replace(/^是[，,]?\s*/, '') || '' }
        }
        if (/^否[，,]?\s*/.test(s) || /^(不予清理|无需清理|不清理|不需要)$/i.test(s)) {
          return { decision: 'ignore', note: s.replace(/^否[，,]?\s*/, '') || '' }
        }
        return null // 无法识别（含结果层值）→ rejected
      }
      const normValue = (v) => {
        const p = parseAssessCell(v)
        return p === null ? null : p.decision
      }
      const noteValue = (raw, cellValue) => {
        // 优先取「是否清理」格内逗号后的备注；否则退探测备注列
        const p = parseAssessCell(cellValue)
        if (p && p.note) return p.note
        for (const k of ['清理备注', '评估备注', '备注', '不清理原因', '原因说明']) {
          const v = String(raw?.[k] ?? '').trim()
          if (v) return v
        }
        return ''
      }
      const result = applyDirtyAssessImport(records, {
        normValue,
        noteValue,
        importedBy: `import:${String(body.filename || 'assess-import')}`,
      })
      logAuditFromRequest(request, 'competitor_dirty.assess_import', {
        filename: String(body.filename || ''),
        updated: result.updated, skipped: result.skipped, rejected: result.rejected,
        unmatched: result.unmatched, total: result.total,
      })
      return result
    },
  )
}
