import {
  DEFAULT_TENANT_ID,
  LEGACY_INSIGHT_PERIOD_ID,
  SCHEMA_VERSION,
} from '../src/domain/constants.js'
import { createInsightPeriod, normalizeInsightPeriod, recordMatchesPeriod, resolveInsightPeriod } from '../src/domain/insightPeriod.js'
import {
  applyRecordWriteMetadata,
  getRecordRevision,
  RECORD_CONFLICT_CODE,
} from '../src/domain/recordRevision.js'
import {
  buildRecordsWhereClause,
  parseRecordPagination,
  recordIndexFields,
} from './recordIndex.js'
import { getDb } from './db.js'
import { META_KEY_STORAGE_INIT } from './businessDb.js'
import { bumpDataRevision, bumpRecordsRevision, bumpSnapshotsRevision } from './dataRevision.js'
import { markInsightSnapshotsDirtyForRecords } from './insightSnapshotDirty.js'
import {
  analysisRunMatchesClearFilter,
  isClearAllImportedData,
  pendingTagCandidateMatchesClearFilter,
  recordMatchesClearFilter,
  snapshotMatchesClearFilter,
} from '../src/storage/clearImportedData.js'
import {
  clearRecordIndex,
  deleteRecordIndex,
  upsertRecordIndex,
} from './assistantSearchIndex.js'
import { getCatalogProducts } from '../src/lib/productCatalogLoader.js'
import {
  POST_USE_RATING_CATALOG_SEED_PRODUCTS,
  getPostUseRatingProductNames,
  scopePostUseRatingRecords,
} from '../src/lib/productCatalog/postUseRatingProducts.js'
import { buildDepartmentStatusTrends } from '../src/lib/postUseRating/statusTrends.js'

/**
 * @param {import('../src/storage/adapter.js').RecordQuery} [query]
 * @param {import('../src/domain/records.js').InsightRecord[]} records
 * @param {import('../src/domain/insightPeriod.js').InsightPeriod | null} [period]
 */
function filterRecords(records, query = {}, period = null) {
  const normalized = period ? normalizeInsightPeriod(period) : null
  return records.filter((r) => {
    if (query.tenantId && r.tenantId !== query.tenantId) return false
    if (query.dataSourceType && r.dataSourceType !== query.dataSourceType) return false
    if (query.dataSourceTypes?.length && !query.dataSourceTypes.includes(r.dataSourceType)) return false
    if (query.importBatchId && r.importBatchId !== query.importBatchId) return false
    if (query.insightPeriodId) {
      if (normalized) {
        if (!recordMatchesPeriod(r, normalized)) return false
      } else if (r.insightPeriodId && r.insightPeriodId !== query.insightPeriodId) {
        return false
      } else if (!r.insightPeriodId && query.insightPeriodId !== LEGACY_INSIGHT_PERIOD_ID) {
        return false
      }
    }
    return true
  })
}

function parseJson(text) {
  return JSON.parse(text)
}

/** fields=list 时剔除的大文本字段黑名单（仅在抽屉/retag/update 按需拉全量）。
 *  注意：sourceColumns 不在此列——它存的是中文列名→值的映射（每条 ~10 个 key、每个值几十字符），
 *  导出分析结果时需要从中读取客户信息列（客户类型/集团名称/编码/省份/地市/登录账号/服务等级），
 *  裁剪后首屏加载的数据将缺失这些列导致导出为空。 */
const LIST_PROJECTION_OMITTED_FIELDS = [
  'rawText',
  'handlingText',
  'customerQuote',
  'responseText',
]

/**
 * 按 fields 投影记录 payload：list 黑名单裁剪大文本字段，full/默认原样返回。
 * @template {{ [k: string]: unknown }} T
 * @param {T} record
 * @param {'list' | 'full' | undefined} [fields]
 * @returns {T}
 */
function projectRecordPayload(record, fields) {
  if (fields !== 'list' || !record || typeof record !== 'object') return record
  /** @type {Record<string, unknown>} */
  const next = {}
  for (const key of Object.keys(record)) {
    if (LIST_PROJECTION_OMITTED_FIELDS.includes(key)) continue
    next[key] = record[key]
  }
  return /** @type {T} */ (next)
}

/** Keep list and changed-record projections identical for the three-state generalization filter. */
function attachGeneralizationFlags(db, records) {
  if (!records.length) return records
  try {
    const ids = records.map((record) => String(record.id || '')).filter(Boolean)
    const placeholders = ids.map(() => '?').join(',')
    const linkedIds = new Set(db.prepare(`
      SELECT DISTINCT record_id FROM generalization_issue_links
      WHERE link_status = 'confirmed' AND record_id IN (${placeholders})
    `).all(...ids).map((row) => String(row.record_id)))
    const hintedIds = new Set(db.prepare(`
      SELECT id FROM generalization_hints WHERE id IN (${placeholders})
    `).all(...ids).map((row) => String(row.id)))
    return records.map((record) => {
      const id = String(record.id || '')
      return {
        ...record,
        generalization: linkedIds.has(id) ? 'linked' : hintedIds.has(id) ? 'suggested' : 'none',
      }
    })
  } catch {
    // 旧库缺少泛化表时保持原投影。
    return records
  }
}

function stringifyJson(value) {
  return JSON.stringify(value)
}

export const TICKET_ID_CONFLICT_CODE = 'TICKET_ID_CONFLICT'

const RECORDS_UPSERT_SQL = `
  INSERT INTO records (id, payload, import_month, data_source_type, tenant_id, import_batch_id, ticket_id)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    payload = excluded.payload,
    import_month = excluded.import_month,
    data_source_type = excluded.data_source_type,
    tenant_id = excluded.tenant_id,
    import_batch_id = excluded.import_batch_id,
    ticket_id = excluded.ticket_id`

/**
 * ticket_id 唯一索引冲突（better-sqlite3 扩展错误码）
 * @param {unknown} err
 */
function isTicketUniqueViolation(err) {
  return /** @type {{ code?: string }} */ (err)?.code === 'SQLITE_CONSTRAINT_UNIQUE'
}

/**
 * @param {{ ticketId?: string }} record
 */
function toTicketIdConflictError(record) {
  const err = new Error(
    `工单号 ${record?.ticketId || ''} 在系统中已存在，无法重复写入`,
  )
  err.code = TICKET_ID_CONFLICT_CODE
  return err
}

/**
 * 更新已有记录且工单号未变更时保留原 ticket_id 列值：
 * 历史重复组中被迁移置 NULL 的行可正常编辑其他字段，不会误触唯一索引。
 * @param {string | null} computedTicketId recordIndexFields 计算值
 * @param {{ ticketId?: string } | null} existing 已有记录 payload
 * @param {string | null | undefined} existingColumn 已有行 ticket_id 列值
 */
function resolveTicketIdColumn(computedTicketId, existing, existingColumn) {
  if (!existing) return computedTicketId
  const existingTicketId =
    typeof existing.ticketId === 'string' ? existing.ticketId.trim() : ''
  if (existingTicketId === (computedTicketId || '')) {
    return existingColumn ?? null
  }
  return computedTicketId
}

const META_KEY_PERIODS = 'insight_periods'

export const storageRepository = {
  async init() {
    const initialized = this.getMeta(META_KEY_STORAGE_INIT)
    if (!initialized) {
      const legacy = createInsightPeriod(
        {
          id: LEGACY_INSIGHT_PERIOD_ID,
          label: '历史数据（默认周期）',
          startDate: '2000-01-01',
          endDate: '2099-12-31',
          status: 'active',
        },
        SCHEMA_VERSION,
        DEFAULT_TENANT_ID,
      )
      this.putMeta(META_KEY_PERIODS, [legacy])
      this.putMeta(META_KEY_STORAGE_INIT, true)
    }
  },

  listInsightPeriods() {
    const value = this.getMeta(META_KEY_PERIODS)
    return /** @type {import('../src/domain/insightPeriod.js').InsightPeriod[]} */ (value ?? [])
  },

  putInsightPeriod(period) {
    const list = this.listInsightPeriods()
    const idx = list.findIndex((p) => p.id === period.id)
    const next = [...list]
    if (idx >= 0) next[idx] = { ...period, updatedAt: new Date().toISOString() }
    else next.push(period)
    this.putMeta(META_KEY_PERIODS, next)
  },

  getInsightPeriod(id) {
    const fromList = this.listInsightPeriods().find((p) => p.id === id) ?? null
    return resolveInsightPeriod(id, fromList)
  },

  /**
   * @param {import('../src/storage/adapter.js').RecordQuery & { fields?: 'list' | 'full', generalizationFilter?: 'linked' | 'suggested' | 'none' }} [query]
   * @returns {{ records: import('../src/domain/records.js').InsightRecord[]; total: number; limit: number | null; offset: number }}
   */
  listRecords(query = {}) {
    const db = getDb()
    const period = query.insightPeriodId ? this.getInsightPeriod(query.insightPeriodId) : null
    const { limit, offset } = parseRecordPagination(query)
    const { where, params } = buildRecordsWhereClause(query, period)
    // G4-1 举一反三三态筛选（linked=已关联 confirmed / suggested=被建议 pending hint / none=均无）：
    // SQL 层 EXISTS/NOT EXISTS 先过滤后分页（对齐既有纪律——分页正确性）
    const genFilter = query.generalizationFilter
    let genWhere = ''
    /** @type {unknown[]} */
    const genParams = []
    if (genFilter === 'linked') {
      genWhere = ` AND EXISTS (
        SELECT 1 FROM generalization_issue_links g
        WHERE g.record_id = records.id AND g.link_status = 'confirmed')`
    } else if (genFilter === 'suggested') {
      genWhere = ` AND EXISTS (
        SELECT 1 FROM generalization_hints h WHERE h.id = records.id) AND NOT EXISTS (
        SELECT 1 FROM generalization_issue_links g
        WHERE g.record_id = records.id AND g.link_status = 'confirmed')`
    } else if (genFilter === 'none') {
      genWhere = ` AND NOT EXISTS (
        SELECT 1 FROM generalization_issue_links g
        WHERE g.record_id = records.id AND g.link_status = 'confirmed') AND NOT EXISTS (
        SELECT 1 FROM generalization_hints h WHERE h.id = records.id)`
    }

    const total = db
      .prepare(`SELECT COUNT(*) AS n FROM records WHERE ${where}${genWhere}`)
      .get(...[...params, ...genParams]).n

    let sql = `SELECT payload FROM records WHERE ${where}${genWhere} ORDER BY import_month DESC, id ASC`
    const listParams = [...params, ...genParams]
    if (limit != null) {
      sql += ' LIMIT ? OFFSET ?'
      listParams.push(limit, offset)
    }

    const rows = db.prepare(sql).all(...listParams)
    let records = rows.map((r) => projectRecordPayload(parseJson(r.payload), query.fields))

    if (period && query.insightPeriodId) {
      records = filterRecords(records, query, period)
    } else if (query.importBatchId) {
      records = filterRecords(records, query, null)
    }

    // G4-1：三态派生 flag 附投影；增量按 ID 读取复用同一口径。
    records = attachGeneralizationFlags(db, records)

    return {
      records,
      total,
      limit: limit ?? total,
      offset: limit != null ? offset : 0,
    }
  },

  /** @param {string[]} ids @param {'list' | 'full'} [fields] */
  listRecordsByIds(ids, fields = 'list') {
    const unique = [...new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean))]
    if (!unique.length) return []
    const db = getDb()
    const records = []
    for (let i = 0; i < unique.length; i += 500) {
      const chunk = unique.slice(i, i + 500)
      const placeholders = chunk.map(() => '?').join(',')
      const rows = db.prepare(`SELECT payload FROM records WHERE id IN (${placeholders})`).all(...chunk)
      const projected = rows.map((row) => projectRecordPayload(parseJson(row.payload), fields))
      records.push(...attachGeneralizationFlags(db, projected))
    }
    return records
  },

  /**
   * 按省代表回访记录 id 反查用后即评明细（2026-12-18 设计 D22 删除联动）。
   * 走 payload JSON 字段查询，不依赖全表 listRecords 扫描；只返回 post_use_rating 明细。
   * @param {string} customerVisitId
   * @returns {string[]} 明细 id 列表
   */
  listRecordIdsByCustomerVisitId(customerVisitId) {
    const target = String(customerVisitId ?? '').trim()
    if (!target) return []
    const db = getDb()
    const rows = db
      .prepare(
        `SELECT id FROM records
         WHERE data_source_type = 'post_use_rating' AND json_extract(payload, '$.customerVisitId') = ?`,
      )
      .all(target)
    return rows.map((row) => String(row.id || '')).filter(Boolean)
  },

  listTicketRecordsForFollowUpImport() {
    const db = getDb()
    const rows = db
      .prepare(
        `SELECT payload FROM records WHERE data_source_type IN ('complaint_ticket', 'consultation_ticket')`,
      )
      .all()
    return rows.map((r) => parseJson(r.payload))
  },

  /**
   * 指定数据源类型下全部非空工单号（用于导入前置全局去重）
   * @param {string} dataSourceType
   * @returns {string[]}
   */
  listTicketIdsBySourceType(dataSourceType) {
    const db = getDb()
    const rows = db
      .prepare(
        `SELECT DISTINCT ticket_id FROM records
         WHERE data_source_type = ? AND ticket_id IS NOT NULL`,
      )
      .all(dataSourceType)
    return rows.map((r) => r.ticket_id).filter(Boolean)
  },

  /**
   * 按数据源 + 工单号批量取全量记录（导入覆盖合并用）
   * @param {string} dataSourceType
   * @param {string[]} ticketIds
   * @returns {import('../src/domain/records.js').InsightRecord[]}
   */
  listRecordsByTicketIds(dataSourceType, ticketIds) {
    const db = getDb()
    const unique = [
      ...new Set(
        (ticketIds || [])
          .map((id) => String(id || '').trim())
          .filter(Boolean),
      ),
    ]
    if (!unique.length) return []
    /** @type {import('../src/domain/records.js').InsightRecord[]} */
    const out = []
    const stmt = db.prepare(
      `SELECT payload FROM records
       WHERE data_source_type = ? AND ticket_id = ?`,
    )
    for (const ticketId of unique) {
      const row = stmt.get(dataSourceType, ticketId)
      if (row?.payload) out.push(parseJson(row.payload))
    }
    return out
  },

  /**
   * 按导入月份×数据源聚合记录数（首屏默认周期推断与空状态跨月提示用，避免全表下载）
   * @param {{ tenantId?: string }} [options]
   * @returns {{ months: Array<{ importMonth: string; count: number }>; bySource: Array<{ dataSourceType: string; importMonth: string; count: number }>; total: number }}
   */
  listImportMonthSummary(options = {}) {
    const db = getDb()
    const tenantId = options.tenantId?.trim()
    const rows = db
      .prepare(
        `SELECT import_month AS importMonth, data_source_type AS dataSourceType, COUNT(*) AS count
         FROM records
         WHERE import_month IS NOT NULL${tenantId ? ' AND tenant_id = ?' : ''}
         GROUP BY import_month, data_source_type`,
      )
      .all(...(tenantId ? [tenantId] : []))
    /** @type {Array<{ dataSourceType: string; importMonth: string; count: number }>} */
    const bySource = []
    /** @type {Map<string, number>} */
    const monthTotals = new Map()
    let total = 0
    for (const r of rows) {
      const importMonth = String(r.importMonth || '').slice(0, 7)
      if (!/^\d{4}-\d{2}$/.test(importMonth)) continue
      const dataSourceType = r.dataSourceType || 'complaint_ticket'
      const count = Number(r.count) || 0
      bySource.push({ dataSourceType, importMonth, count })
      monthTotals.set(importMonth, (monthTotals.get(importMonth) ?? 0) + count)
      total += count
    }
    const months = [...monthTotals.entries()]
      .map(([importMonth, count]) => ({ importMonth, count }))
      .sort((a, b) => (a.importMonth < b.importMonth ? -1 : 1))
    return { months, bySource, total }
  },

  /**
   * 用后即评体验现状趋势：服务端按月聚合，避免把全部明细下发到浏览器。
   * @returns {ReturnType<typeof buildDepartmentStatusTrends>}
   */
  listPostUseStatusTrends() {
    const db = getDb()
    /** @type {object[]} */
    let records = []
    try {
      const rows = db
        .prepare(
          `SELECT
             import_month AS importMonth,
             json_extract(payload, '$.dataSourceType') AS dataSourceType,
             json_extract(payload, '$.ratingScore') AS ratingScore,
             json_extract(payload, '$.channel') AS channel,
             json_extract(payload, '$.sourceSubType') AS sourceSubType,
             json_extract(payload, '$.productName') AS productName,
             json_extract(payload, '$.product') AS product,
             json_extract(payload, '$.createdAt') AS createdAt
           FROM records
           WHERE data_source_type = 'post_use_rating'`,
        )
        .all()
      records = rows.map((row) => ({
        dataSourceType: row.dataSourceType || 'post_use_rating',
        ratingScore: row.ratingScore == null || row.ratingScore === '' ? null : Number(row.ratingScore),
        channel: row.channel || '',
        sourceSubType: row.sourceSubType || '',
        productName: row.productName || '',
        product: row.product || '',
        importMonth: row.importMonth || '',
        createdAt: row.createdAt || '',
      }))
    } catch {
      records = db
        .prepare(`SELECT payload FROM records WHERE data_source_type = 'post_use_rating'`)
        .all()
        .map((row) => parseJson(row.payload))
    }
    const catalog = getCatalogProducts()
    const products = Array.isArray(catalog) && catalog.some((product) => product?.analysisPostUseRating)
      ? catalog
      : POST_USE_RATING_CATALOG_SEED_PRODUCTS
    const productNames = getPostUseRatingProductNames(products)
    return buildDepartmentStatusTrends({
      departmentRecords: scopePostUseRatingRecords(records, products),
      companyRecords: records,
      productNames,
    })
  },

  putRecord(record, options = {}) {
    const db = getDb()
    const existingRow = db
      .prepare('SELECT payload, ticket_id FROM records WHERE id = ?')
      .get(record.id)
    const existing = existingRow ? parseJson(existingRow.payload) : null
    const currentRevision = getRecordRevision(existing)

    if (
      options.expectedRevision != null &&
      options.expectedRevision !== currentRevision
    ) {
      const err = new Error('记录已被他人更新，请刷新后重试')
      err.code = RECORD_CONFLICT_CODE
      err.current = existing
      err.currentRevision = currentRevision
      throw err
    }

    const next = applyRecordWriteMetadata(record, {
      previousRevision: currentRevision,
      actor: options.actor ?? null,
    })
    const idx = recordIndexFields(next)
    try {
      const write = db.transaction(() => {
        db.prepare(RECORDS_UPSERT_SQL).run(
          next.id,
          stringifyJson(next),
          idx.importMonth,
          idx.dataSourceType,
          idx.tenantId,
          idx.importBatchId,
          resolveTicketIdColumn(idx.ticketId, existing, existingRow?.ticket_id),
        )
        upsertRecordIndex(next)
        markInsightSnapshotsDirtyForRecords([existing, next])
      })
      write()
    } catch (err) {
      if (isTicketUniqueViolation(err)) throw toTicketIdConflictError(next)
      throw err
    }
    bumpRecordsRevision()
    return { record: next, recordRevision: next.recordRevision }
  },

  putRecords(records, options = {}) {
    const db = getDb()
    const getExisting = db.prepare('SELECT payload, ticket_id FROM records WHERE id = ?')
    const stmt = db.prepare(RECORDS_UPSERT_SQL)
    let written = 0
    let skippedTicketConflicts = 0
    const tx = db.transaction((items) => {
      const changedRecords = []
      for (const record of items) {
        const row = getExisting.get(record.id)
        const existing = row ? parseJson(row.payload) : null
        const next = applyRecordWriteMetadata(record, {
          previousRevision: getRecordRevision(existing),
          actor: options.actor ?? null,
        })
        const idx = recordIndexFields(next)
        try {
          stmt.run(
            next.id,
            stringifyJson(next),
            idx.importMonth,
            idx.dataSourceType,
            idx.tenantId,
            idx.importBatchId,
            resolveTicketIdColumn(idx.ticketId, existing, row?.ticket_id),
          )
          upsertRecordIndex(next)
          changedRecords.push(existing, next)
          written += 1
        } catch (err) {
          if (isTicketUniqueViolation(err)) {
            skippedTicketConflicts += 1
            console.warn(
              `[storage] 工单号唯一约束跳过写入: ticketId=${next.ticketId || ''} id=${next.id}`,
            )
            continue
          }
          throw err
        }
      }
      if (written) markInsightSnapshotsDirtyForRecords(changedRecords)
    })
    tx(records)
    if (written) bumpRecordsRevision()
    return { written, skippedTicketConflicts }
  },

  replaceAllRecords(records) {
    const db = getDb()
    const previous = db.prepare('SELECT import_month AS importMonth FROM records').all()
    let nulledTicketConflicts = 0
    const tx = db.transaction((items) => {
      db.prepare('DELETE FROM records').run()
      clearRecordIndex()
      const stmt = db.prepare(
        `INSERT INTO records (id, payload, import_month, data_source_type, tenant_id, import_batch_id, ticket_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      /** 输入内若含重复工单号：首条占索引，后续行 ticket_id 置 NULL（payload 保留） */
      const seenTicketKeys = new Set()
      for (const record of items) {
        const idx = recordIndexFields(record)
        let ticketIdColumn = idx.ticketId
        if (ticketIdColumn) {
          const ticketKey = `${idx.tenantId}::${idx.dataSourceType}::${ticketIdColumn}`
          if (seenTicketKeys.has(ticketKey)) {
            ticketIdColumn = null
            nulledTicketConflicts += 1
          } else {
            seenTicketKeys.add(ticketKey)
          }
        }
        stmt.run(
          record.id,
          stringifyJson(record),
          idx.importMonth,
          idx.dataSourceType,
          idx.tenantId,
          idx.importBatchId,
          ticketIdColumn,
        )
        upsertRecordIndex(record)
      }
      markInsightSnapshotsDirtyForRecords([...previous, ...items])
    })
    tx(records)
    if (nulledTicketConflicts) {
      console.warn(
        `[storage] replaceAllRecords 内含重复工单号，已置 NULL 保留 payload: ${nulledTicketConflicts} 条`,
      )
    }
    bumpRecordsRevision()
  },

  /**
   * @param {import('../src/storage/clearImportedData.js').ClearImportedDataOptions} [options]
   * @returns {import('../src/storage/clearImportedData.js').ClearImportedDataResult}
   */
  clearImportedData(options = {}) {
    const db = getDb()
    /** @type {import('../src/storage/clearImportedData.js').ClearImportedDataResult} */
    const result = {
      recordsDeleted: 0,
      snapshotsDeleted: 0,
      runsDeleted: 0,
      artifactsDeleted: 0,
      pendingTagCandidatesDeleted: 0,
    }

    if (isClearAllImportedData(options)) {
      result.recordsDeleted = db.prepare('SELECT COUNT(*) AS n FROM records').get().n
      result.snapshotsDeleted = db.prepare('SELECT COUNT(*) AS n FROM snapshots').get().n
      result.runsDeleted = db.prepare('SELECT COUNT(*) AS n FROM analysis_runs').get().n
      result.artifactsDeleted = db.prepare('SELECT COUNT(*) AS n FROM artifacts').get().n
      result.pendingTagCandidatesDeleted = db
        .prepare("SELECT COUNT(*) AS n FROM tag_candidates WHERE status = 'pending'")
        .get().n
      db.exec(`
        DELETE FROM records;
        DELETE FROM snapshots;
        DELETE FROM analysis_runs;
        DELETE FROM insight_rebuild_jobs;
        DELETE FROM insight_snapshot_dirty_periods;
        DELETE FROM artifacts;
        DELETE FROM tag_candidates WHERE status = 'pending';
      `)
      clearRecordIndex()
      bumpRecordsRevision()
      if (result.snapshotsDeleted) bumpSnapshotsRevision()
      return result
    }

    const period = options.insightPeriodId
      ? this.getInsightPeriod(options.insightPeriodId)
      : null
    const { where, params } = buildRecordsWhereClause(
      {
        insightPeriodId: options.insightPeriodId,
        dataSourceType: options.dataSourceType,
      },
      period,
    )
    const rows = db.prepare(`SELECT id, payload FROM records WHERE ${where}`).all(...params)
    const recordsToDelete = rows
      .map((row) => ({ id: row.id, record: parseJson(row.payload) }))
      .filter(({ record }) => recordMatchesClearFilter(record, options, period))
    const recordIds = recordsToDelete.map(({ id }) => id)

    if (recordIds.length) {
      db.transaction(() => {
        const chunkSize = 500
        for (let i = 0; i < recordIds.length; i += chunkSize) {
          const chunk = recordIds.slice(i, i + chunkSize)
          const placeholders = chunk.map(() => '?').join(',')
          db.prepare(`DELETE FROM records WHERE id IN (${placeholders})`).run(...chunk)
        }
        for (const rid of recordIds) deleteRecordIndex(rid)
        markInsightSnapshotsDirtyForRecords(recordsToDelete.map(({ record }) => record))
      })()
      result.recordsDeleted = recordIds.length
    }

    const deletedRecordIds = new Set(recordIds)
    const snapshotRows = db.prepare('SELECT id FROM snapshots').all()
    for (const row of snapshotRows) {
      if (!snapshotMatchesClearFilter(row.id, options)) continue
      db.prepare('DELETE FROM snapshots WHERE id = ?').run(row.id)
      result.snapshotsDeleted += 1
    }

    const runRows = db.prepare('SELECT id, payload FROM analysis_runs').all()
    /** @type {string[]} */
    const runIdsToDelete = []
    for (const row of runRows) {
      const run = parseJson(row.payload)
      if (!analysisRunMatchesClearFilter(run, options)) continue
      runIdsToDelete.push(row.id)
    }
    for (const runId of runIdsToDelete) {
      result.artifactsDeleted += db
        .prepare('SELECT COUNT(*) AS n FROM artifacts WHERE run_id = ?')
        .get(runId).n
      db.prepare('DELETE FROM artifacts WHERE run_id = ?').run(runId)
      db.prepare('DELETE FROM analysis_runs WHERE id = ?').run(runId)
      result.runsDeleted += 1
    }

    const pending = this.listTagCandidates({ status: 'pending' })
    for (const candidate of pending) {
      if (!pendingTagCandidateMatchesClearFilter(candidate, options, deletedRecordIds)) continue
      this.deleteTagCandidate(candidate.id)
      result.pendingTagCandidatesDeleted += 1
    }

    if (
      result.recordsDeleted ||
      result.snapshotsDeleted ||
      result.runsDeleted ||
      result.pendingTagCandidatesDeleted
    ) {
      if (result.recordsDeleted) bumpRecordsRevision()
      if (result.snapshotsDeleted) bumpSnapshotsRevision()
      if (!result.recordsDeleted && !result.snapshotsDeleted) bumpDataRevision()
    }
    return result
  },

  getRecord(id) {
    const db = getDb()
    const row = db.prepare('SELECT payload FROM records WHERE id = ?').get(id)
    return row ? parseJson(row.payload) : null
  },

  /**
   * 删除举措时清理工单 actionId（保留确立举措文本副本）。
   *
   * @param {string} actionId
   * @returns {number}
   */
  clearRecordActionReferences(actionId) {
    const id = String(actionId ?? '').trim()
    if (!id) return 0

    const db = getDb()
    const rows = db
      .prepare(`SELECT id, payload FROM records WHERE json_extract(payload, '$.actionId') = ?`)
      .all(id)

    let cleared = 0
    for (const row of rows) {
      const record = parseJson(row.payload)
      if (String(record.actionId ?? '').trim() !== id) continue
      this.putRecord({ ...record, actionId: '' })
      cleared += 1
    }
    return cleared
  },

  deleteRecord(id) {
    const db = getDb()
    const deleted = db.transaction(() => {
      const previous = this.getRecord(id)
      if (!previous) return false
      db.prepare('DELETE FROM records WHERE id = ?').run(id)
      deleteRecordIndex(id)
      markInsightSnapshotsDirtyForRecords([previous])
      return true
    })()
    if (deleted) bumpRecordsRevision()
  },

  putAnalysisRun(run) {
    const db = getDb()
    db.prepare(
      `INSERT OR REPLACE INTO analysis_runs (id, idempotency_key, insight_period_id, payload)
       VALUES (?, ?, ?, ?)`,
    ).run(run.id, run.idempotencyKey ?? null, run.insightPeriodId, stringifyJson(run))
  },

  getAnalysisRun(id) {
    const row = getDb().prepare('SELECT payload FROM analysis_runs WHERE id = ?').get(id)
    return row ? parseJson(row.payload) : null
  },

  findRunByIdempotencyKey(idempotencyKey) {
    const row = getDb()
      .prepare('SELECT payload FROM analysis_runs WHERE idempotency_key = ?')
      .get(idempotencyKey)
    return row ? parseJson(row.payload) : null
  },

  listAnalysisRuns(insightPeriodId, dataSourceType) {
    const db = getDb()
    let runs = db
      .prepare('SELECT payload FROM analysis_runs WHERE insight_period_id = ?')
      .all(insightPeriodId)
      .map((r) => parseJson(r.payload))
    if (dataSourceType) {
      runs = runs.filter((r) => r.dataSourceType === dataSourceType)
    }
    return runs
  },

  putInsightRebuildJob(job) {
    const db = getDb()
    db.prepare(
      `INSERT OR REPLACE INTO insight_rebuild_jobs (id, insight_period_id, idempotency_key, status, payload)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      job.id,
      job.insightPeriodId,
      job.idempotencyKey ?? null,
      job.status,
      stringifyJson(job),
    )
  },

  getInsightRebuildJob(id) {
    const row = getDb().prepare('SELECT payload FROM insight_rebuild_jobs WHERE id = ?').get(id)
    return row ? parseJson(row.payload) : null
  },

  findActiveInsightRebuildJob(insightPeriodId) {
    const rows = getDb()
      .prepare(
        `SELECT payload FROM insight_rebuild_jobs
         WHERE insight_period_id = ?
         AND status IN ('queued', 'running')`,
      )
      .all(insightPeriodId)
    /** @type {import('../src/domain/insightRebuildJob.js').InsightRebuildJob | null} */
    let latest = null
    for (const row of rows) {
      const job = parseJson(row.payload)
      if (!job || (job.status !== 'queued' && job.status !== 'running')) continue
      if (!latest || String(job.createdAt || '') > String(latest.createdAt || '')) {
        latest = job
      }
    }
    return latest
  },

  listInsightRebuildJobs(insightPeriodId, limit = 10) {
    const rows = getDb()
      .prepare(
        `SELECT payload FROM insight_rebuild_jobs
         WHERE insight_period_id = ?
         ORDER BY json_extract(payload, '$.createdAt') DESC
         LIMIT ?`,
      )
      .all(insightPeriodId, limit)
    return rows.map((r) => parseJson(r.payload))
  },

  recoverOrphanedInsightRebuildJobs() {
    const db = getDb()
    const rows = db
      .prepare(`SELECT id, payload FROM insight_rebuild_jobs WHERE status IN ('queued', 'running')`)
      .all()
    const now = new Date().toISOString()
    for (const row of rows) {
      const job = parseJson(row.payload)
      if (!job) continue
      const recovered = {
        ...job,
        status: 'failed',
        errorSummary: '服务重启，任务已中断',
        finishedAt: now,
        progress: { ...job.progress, stage: null },
      }
      db.prepare(
        `UPDATE insight_rebuild_jobs SET status = ?, payload = ? WHERE id = ?`,
      ).run('failed', stringifyJson(recovered), row.id)
    }
    return rows.length
  },

  putArtifact(artifact, debug = false) {
    const db = getDb()
    db.prepare(
      'INSERT OR REPLACE INTO artifacts (id, run_id, debug, payload) VALUES (?, ?, ?, ?)',
    ).run(artifact.id, artifact.runId, debug ? 1 : 0, stringifyJson(artifact))
  },

  listArtifactsByRun(runId, debug = false) {
    const rows = getDb()
      .prepare('SELECT payload FROM artifacts WHERE run_id = ? AND debug = ?')
      .all(runId, debug ? 1 : 0)
    return rows.map((r) => parseJson(r.payload))
  },

  putSnapshot(snapshot) {
    const db = getDb()
    db.prepare(
      'INSERT OR REPLACE INTO snapshots (id, insight_period_id, payload) VALUES (?, ?, ?)',
    ).run(snapshot.id, snapshot.insightPeriodId, stringifyJson(snapshot))
    bumpDataRevision()
  },

  getSnapshot(id) {
    const row = getDb().prepare('SELECT payload FROM snapshots WHERE id = ?').get(id)
    return row ? parseJson(row.payload) : null
  },

  listSnapshotsByPeriod(insightPeriodId) {
    const rows = getDb()
      .prepare('SELECT payload FROM snapshots WHERE insight_period_id = ?')
      .all(insightPeriodId)
    return rows.map((r) => parseJson(r.payload))
  },

  /**
   * 将全部期间「用后即评」与「概述」快照批量标记为 stale。
   * 服务端一次 SQL 完成，替代旧版客户端逐期间全量下载/整包回传的失效方式。
   * @returns {number} 本次更新的快照数量
   */
  markPostUseDependentSnapshotsStale() {
    const db = getDb()
    const info = db
      .prepare(
        `UPDATE snapshots
            SET payload = json_set(payload, '$.status', 'stale')
          WHERE json_extract(payload, '$.status') = 'ready'
            AND (id LIKE 'snapshot:%:post_use_rating' OR id LIKE 'overview:%')`,
      )
      .run()
    if (info.changes > 0) bumpDataRevision()
    return info.changes
  },

  getMeta(key) {
    const row = getDb().prepare('SELECT value FROM meta WHERE key = ?').get(key)
    return row ? parseJson(row.value) : null
  },

  putMeta(key, value) {
    getDb()
      .prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
      .run(key, stringifyJson(value))
  },

  deleteMeta(key) {
    getDb().prepare('DELETE FROM meta WHERE key = ?').run(key)
  },

  listTagCandidates(filters = {}) {
    const db = getDb()
    let sql = 'SELECT payload FROM tag_candidates'
    const params = []
    const clauses = []
    if (filters.status) {
      clauses.push('status = ?')
      params.push(filters.status)
    }
    if (filters.tagType) {
      clauses.push('tag_type = ?')
      params.push(filters.tagType)
    }
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`
    const list = db.prepare(sql).all(...params).map((r) => parseJson(r.payload))
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  },

  putTagCandidate(candidate) {
    const db = getDb()
    db.prepare(
      'INSERT OR REPLACE INTO tag_candidates (id, status, tag_type, payload) VALUES (?, ?, ?, ?)',
    ).run(candidate.id, candidate.status, candidate.tagType, stringifyJson(candidate))
    bumpDataRevision()
  },

  deleteTagCandidate(id) {
    getDb().prepare('DELETE FROM tag_candidates WHERE id = ?').run(id)
    bumpDataRevision()
  },

  putTagCandidates(candidates) {
    const db = getDb()
    const stmt = db.prepare(
      'INSERT OR REPLACE INTO tag_candidates (id, status, tag_type, payload) VALUES (?, ?, ?, ?)',
    )
    const tx = db.transaction((items) => {
      for (const c of items) stmt.run(c.id, c.status, c.tagType, stringifyJson(c))
    })
    tx(candidates)
    if (candidates.length) bumpDataRevision()
  },

  getStats() {
    const db = getDb()
    const records = db.prepare('SELECT COUNT(*) AS n FROM records').get().n
    const snapshots = db.prepare('SELECT COUNT(*) AS n FROM snapshots').get().n
    const tagCandidates = db.prepare('SELECT COUNT(*) AS n FROM tag_candidates').get().n
    return { records, snapshots, tagCandidates }
  },

  /**
   * 服务端为空时一次性导入本机全量数据（多人共用前的首次迁移）
   * @param {{
   *   records?: import('../src/domain/records.js').InsightRecord[]
   *   periods?: import('../src/domain/insightPeriod.js').InsightPeriod[]
   *   snapshots?: (import('../src/domain/snapshot.js').InsightSnapshot | import('../src/domain/snapshot.js').OverviewSnapshot)[]
   *   runs?: import('../src/domain/analysisRun.js').AnalysisRun[]
   *   artifacts?: { artifact: import('../src/domain/analysisRun.js').RecordArtifact | import('../src/domain/analysisRun.js').RunArtifact; debug?: boolean }[]
   *   tagCandidates?: import('../src/domain/tagCandidate.js').TagCandidate[]
   *   meta?: { key: string; value: unknown }[]
   * }} payload
   */
  bootstrapFromLocal(payload) {
    const stats = this.getStats()
    if (stats.records > 0) {
      throw new Error('服务端已有数据，跳过迁移')
    }

    if (payload.records?.length) this.replaceAllRecords(payload.records)
    if (payload.periods?.length) {
      for (const period of payload.periods) this.putInsightPeriod(period)
    }
    if (payload.snapshots?.length) {
      for (const snapshot of payload.snapshots) this.putSnapshot(snapshot)
    }
    if (payload.runs?.length) {
      for (const run of payload.runs) this.putAnalysisRun(run)
    }
    if (payload.artifacts?.length) {
      for (const { artifact, debug } of payload.artifacts) {
        this.putArtifact(artifact, Boolean(debug))
      }
    }
    if (payload.tagCandidates?.length) this.putTagCandidates(payload.tagCandidates)
    if (payload.meta?.length) {
      for (const { key, value } of payload.meta) {
        if (value != null) this.putMeta(key, value)
      }
    }

    if (payload.records?.length) bumpRecordsRevision()
    else bumpDataRevision()
    return {
      records: payload.records?.length || 0,
      snapshots: payload.snapshots?.length || 0,
      tagCandidates: payload.tagCandidates?.length || 0,
    }
  },
}
