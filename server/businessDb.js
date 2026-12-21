import { getDb } from './db.js'
import { recordIndexFields } from './recordIndex.js'
import { migrateBuiltinJourneysInSnapshot } from '../src/lib/tagLibrary/migrateBuiltinJourneys.js'
import { migrateProductCatalogKeys } from '../src/lib/migrateProductCatalogKeys.js'
import {
  mergeSharedBandwidthIntoEipCatalog,
  SHARED_BANDWIDTH_LEGACY_PRODUCT_KEY,
  SHARED_BANDWIDTH_SPEC_NAME,
} from '../src/lib/productCatalog/sharedBandwidthSpec.js'
import {
  migrateSharedTagsInSnapshot,
  migrateSharedTagsOnRecord,
} from '../src/lib/tagLibrary/migrateSharedTags.js'
import { migrateApiPatrolSeeds } from './patrolMigration.js'

const META_KEY_STORAGE_INIT = 'storage_v2_initialized'
const META_KEY_DC_PRODUCT_KEY_MIGRATION = 'migrate_ecc_to_dc_product_key_v1'
const META_KEY_SHARED_BANDWIDTH_TO_EIP = 'migrate_shared_bandwidth_to_eip_spec_v1'
const META_KEY_SLB_BUILTIN_JOURNEYS = 'migrate_slb_builtin_journeys_v1'
const META_KEY_BUILTIN_JOURNEYS_V2 = 'migrate_builtin_journeys_v2'
const META_KEY_PRODUCT_CATALOG_CANONICAL = 'migrate_product_catalog_canonical_keys_v1'
const META_KEY_SHARED_TAGS_V2 = 'migrate_shared_tags_v2'
const META_KEY_SHARED_TAGS_V3 = 'migrate_shared_tags_v3_problem_types_12'
const META_KEY_OBSERVATION_LAST_SEEN_MONTH = 'migrate_observation_last_seen_to_month_v1'
/** 2026-12-19：first_seen_at 对齐 last_seen_at 口径（关联动作时刻 → 关联记录最早数据月份）。 */
const META_KEY_OBSERVATION_FIRST_SEEN_MONTH = 'migrate_observation_first_seen_to_month_v1'

const LEGACY_DC_PRODUCT_KEYS = new Set(['ecc', 'yunzx', 'yunzhuanxian'])

function migrateLegacyDcProductKeys(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_DC_PRODUCT_KEY_MIGRATION)
  if (done) return

  const rows = db.prepare('SELECT id, payload FROM records').all()
  if (!rows.length) {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      META_KEY_DC_PRODUCT_KEY_MIGRATION,
      JSON.stringify({ migratedRecords: 0, at: new Date().toISOString() }),
    )
    return
  }

  const update = db.prepare('UPDATE records SET payload = ? WHERE id = ?')
  let migratedRecords = 0
  const tx = db.transaction((items) => {
    for (const row of items) {
      const record = JSON.parse(row.payload)
      const pk = record.productKey?.trim()
      const tk = record.taxonomyKey?.trim()
      if (
        (pk && LEGACY_DC_PRODUCT_KEYS.has(pk)) ||
        (tk && LEGACY_DC_PRODUCT_KEYS.has(tk))
      ) {
        if (pk && LEGACY_DC_PRODUCT_KEYS.has(pk)) record.productKey = 'dc'
        if (tk && LEGACY_DC_PRODUCT_KEYS.has(tk)) record.taxonomyKey = 'dc'
        update.run(JSON.stringify(record), row.id)
        migratedRecords += 1
      }
    }
  })
  tx(rows)

  const metaRow = db.prepare('SELECT value FROM meta WHERE key = ?').get('taxonomy_managed')
  if (metaRow?.value) {
    try {
      const snapshot = JSON.parse(metaRow.value)
      if (snapshot?.products) {
        let metaChanged = false
        for (const legacyKey of LEGACY_DC_PRODUCT_KEYS) {
          if (snapshot.products[legacyKey]) {
            if (!snapshot.products.dc) {
              snapshot.products.dc = { ...snapshot.products[legacyKey], key: 'dc' }
            }
            delete snapshot.products[legacyKey]
            metaChanged = true
          }
        }
        const dc = snapshot.products.dc
        if (dc && !dc.name) {
          dc.name = '云专线'
          metaChanged = true
        }
        if (metaChanged) {
          snapshot.updatedAt = new Date().toISOString()
          db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
            'taxonomy_managed',
            JSON.stringify(snapshot),
          )
        }
      }
    } catch {
      /* ignore malformed taxonomy_managed */
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_DC_PRODUCT_KEY_MIGRATION,
    JSON.stringify({ migratedRecords, at: new Date().toISOString() }),
  )
}

function migrateSharedBandwidthRecordPayload(record) {
  let changed = false
  const pk = record.productKey?.trim()
  const tk = record.taxonomyKey?.trim()
  const product = record.product?.trim()
  const spec = record.productSpec?.trim()

  if (pk === SHARED_BANDWIDTH_LEGACY_PRODUCT_KEY || tk === SHARED_BANDWIDTH_LEGACY_PRODUCT_KEY) {
    record.productKey = 'eip'
    record.taxonomyKey = 'eip'
    changed = true
  }
  if (product === SHARED_BANDWIDTH_LEGACY_PRODUCT_KEY) {
    record.product = '弹性公网IP'
    changed = true
  }
  if (spec === SHARED_BANDWIDTH_LEGACY_PRODUCT_KEY || (!spec && product === SHARED_BANDWIDTH_LEGACY_PRODUCT_KEY)) {
    record.productSpec = SHARED_BANDWIDTH_SPEC_NAME
    changed = true
  }
  return changed
}

/**
 * 目录快照的「共享带宽 → EIP 规格」归并。
 * 逻辑统一在 src/lib/productCatalog/specMergeRules.js 的规则引擎中，此处仅调用。
 * @param {import('../src/lib/productCatalogLoader.js').CatalogProduct[]} products
 */
function migrateSharedBandwidthCatalogProducts(products) {
  return mergeSharedBandwidthIntoEipCatalog(products)
}

function migrateSharedBandwidthToEipSpec(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_SHARED_BANDWIDTH_TO_EIP)
  if (done) return

  const rows = db.prepare('SELECT id, payload FROM records').all()
  const update = db.prepare('UPDATE records SET payload = ? WHERE id = ?')
  let migratedRecords = 0
  const tx = db.transaction((items) => {
    for (const row of items) {
      const record = JSON.parse(row.payload)
      if (migrateSharedBandwidthRecordPayload(record)) {
        update.run(JSON.stringify(record), row.id)
        migratedRecords += 1
      }
    }
  })
  tx(rows)

  for (const metaKey of ['taxonomy_managed', 'product_catalog_managed_v1']) {
    const metaRow = db.prepare('SELECT value FROM meta WHERE key = ?').get(metaKey)
    if (!metaRow?.value) continue
    try {
      const snapshot = JSON.parse(metaRow.value)
      let metaChanged = false
      if (metaKey === 'taxonomy_managed' && snapshot?.products?.[SHARED_BANDWIDTH_LEGACY_PRODUCT_KEY]) {
        delete snapshot.products[SHARED_BANDWIDTH_LEGACY_PRODUCT_KEY]
        metaChanged = true
      }
      if (metaKey === 'product_catalog_managed_v1' && snapshot?.products) {
        const { products, changed } = migrateSharedBandwidthCatalogProducts(snapshot.products)
        if (changed) {
          snapshot.products = products
          metaChanged = true
        }
      }
      if (metaChanged) {
        snapshot.updatedAt = new Date().toISOString()
        db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
          metaKey,
          JSON.stringify(snapshot),
        )
      }
    } catch {
      /* ignore malformed meta */
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_SHARED_BANDWIDTH_TO_EIP,
    JSON.stringify({ migratedRecords, at: new Date().toISOString() }),
  )
}

function migrateSlbBuiltinJourneysInMeta(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_SLB_BUILTIN_JOURNEYS)
  if (done) return

  const metaRow = db.prepare('SELECT value FROM meta WHERE key = ?').get('taxonomy_managed')
  if (metaRow?.value) {
    try {
      const snapshot = JSON.parse(metaRow.value)
      if (migrateBuiltinJourneysInSnapshot(snapshot)) {
        snapshot.updatedAt = new Date().toISOString()
        db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
          'taxonomy_managed',
          JSON.stringify(snapshot),
        )
      }
    } catch {
      /* ignore malformed taxonomy_managed */
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_SLB_BUILTIN_JOURNEYS,
    JSON.stringify({ at: new Date().toISOString() }),
  )
}

function migrateBuiltinJourneysV2InMeta(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_BUILTIN_JOURNEYS_V2)
  if (done) return

  const metaRow = db.prepare('SELECT value FROM meta WHERE key = ?').get('taxonomy_managed')
  if (metaRow?.value) {
    try {
      const snapshot = JSON.parse(metaRow.value)
      if (migrateBuiltinJourneysInSnapshot(snapshot)) {
        snapshot.updatedAt = new Date().toISOString()
        db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
          'taxonomy_managed',
          JSON.stringify(snapshot),
        )
      }
    } catch {
      /* ignore malformed taxonomy_managed */
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_BUILTIN_JOURNEYS_V2,
    JSON.stringify({ at: new Date().toISOString() }),
  )
}

function migrateProductCatalogCanonicalKeys(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_PRODUCT_CATALOG_CANONICAL)
  if (done) return

  const metaRow = db.prepare('SELECT value FROM meta WHERE key = ?').get('product_catalog_managed_v1')
  if (metaRow?.value) {
    try {
      const snapshot = JSON.parse(metaRow.value)
      if (snapshot?.products?.length) {
        const { products, changed } = migrateProductCatalogKeys(snapshot.products)
        if (changed) {
          snapshot.products = products
          snapshot.updatedAt = new Date().toISOString()
          db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
            'product_catalog_managed_v1',
            JSON.stringify(snapshot),
          )
        }
      }
    } catch {
      /* ignore malformed product_catalog_managed_v1 */
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_PRODUCT_CATALOG_CANONICAL,
    JSON.stringify({ at: new Date().toISOString() }),
  )
}

function migrateSharedTagsV2(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_SHARED_TAGS_V2)
  if (done) return

  const rows = db.prepare('SELECT id, payload FROM records').all()
  const update = db.prepare('UPDATE records SET payload = ? WHERE id = ?')
  let migratedRecords = 0
  const tx = db.transaction((items) => {
    for (const row of items) {
      const record = JSON.parse(row.payload)
      if (migrateSharedTagsOnRecord(record)) {
        update.run(JSON.stringify(record), row.id)
        migratedRecords += 1
      }
    }
  })
  tx(rows)

  const metaRow = db.prepare('SELECT value FROM meta WHERE key = ?').get('taxonomy_managed')
  if (metaRow?.value) {
    try {
      const snapshot = JSON.parse(metaRow.value)
      if (migrateSharedTagsInSnapshot(snapshot)) {
        snapshot.updatedAt = new Date().toISOString()
        db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
          'taxonomy_managed',
          JSON.stringify(snapshot),
        )
      }
    } catch {
      /* ignore malformed taxonomy_managed */
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_SHARED_TAGS_V2,
    JSON.stringify({ migratedRecords, at: new Date().toISOString() }),
  )
}

function migrateSharedTagsV3(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_SHARED_TAGS_V3)
  if (done) return

  const rows = db.prepare('SELECT id, payload FROM records').all()
  const update = db.prepare('UPDATE records SET payload = ? WHERE id = ?')
  let migratedRecords = 0
  const tx = db.transaction((items) => {
    for (const row of items) {
      const record = JSON.parse(row.payload)
      if (migrateSharedTagsOnRecord(record)) {
        update.run(JSON.stringify(record), row.id)
        migratedRecords += 1
      }
    }
  })
  tx(rows)

  const metaRow = db.prepare('SELECT value FROM meta WHERE key = ?').get('taxonomy_managed')
  if (metaRow?.value) {
    try {
      const snapshot = JSON.parse(metaRow.value)
      if (migrateSharedTagsInSnapshot(snapshot)) {
        snapshot.updatedAt = new Date().toISOString()
        db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
          'taxonomy_managed',
          JSON.stringify(snapshot),
        )
      }
    } catch {
      /* ignore malformed taxonomy_managed */
    }
  }

  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_SHARED_TAGS_V3,
    JSON.stringify({ migratedRecords, at: new Date().toISOString() }),
  )
}

function migrateRecordsIndexColumns(db) {
  const cols = db.prepare('PRAGMA table_info(records)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('import_month')) {
    db.exec(`
      ALTER TABLE records ADD COLUMN import_month TEXT NOT NULL DEFAULT '';
      ALTER TABLE records ADD COLUMN data_source_type TEXT NOT NULL DEFAULT 'complaint_ticket';
      ALTER TABLE records ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'local';
      ALTER TABLE records ADD COLUMN import_batch_id TEXT NOT NULL DEFAULT '';
    `)
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_records_import_month ON records(import_month);
      CREATE INDEX IF NOT EXISTS idx_records_source ON records(data_source_type);
      CREATE INDEX IF NOT EXISTS idx_records_tenant ON records(tenant_id);
    `)
    const rows = db.prepare('SELECT id, payload FROM records').all()
    const stmt = db.prepare(
      `UPDATE records SET import_month = ?, data_source_type = ?, tenant_id = ?, import_batch_id = ? WHERE id = ?`,
    )
    const tx = db.transaction((items) => {
      for (const row of items) {
        const record = JSON.parse(row.payload)
        const idx = recordIndexFields(record)
        stmt.run(idx.importMonth, idx.dataSourceType, idx.tenantId, idx.importBatchId, row.id)
      }
    })
    tx(rows)
  }
}

/**
 * records.ticket_id 提取列 + (tenant_id, data_source_type, ticket_id) 唯一索引。
 * 历史重复组：每组仅保留一条带 ticket_id（id 最小者），其余置 NULL——payload 不动，
 * 保证建索引不丢数据；空工单号一律 NULL（唯一索引下多行 NULL 互不冲突）。
 */
function migrateRecordsTicketIdColumn(db) {
  const cols = db.prepare('PRAGMA table_info(records)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('ticket_id')) {
    const tx = db.transaction(() => {
      db.exec(`ALTER TABLE records ADD COLUMN ticket_id TEXT`)
      db.prepare(
        `UPDATE records SET ticket_id = NULLIF(trim(json_extract(payload, '$.ticketId')), '')`,
      ).run()
      db.prepare(
        `UPDATE records SET ticket_id = NULL
         WHERE ticket_id IS NOT NULL AND id NOT IN (
           SELECT MIN(id) FROM records WHERE ticket_id IS NOT NULL
           GROUP BY tenant_id, data_source_type, ticket_id
         )`,
      ).run()
    })
    tx()
  }
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_records_ticket_unique
     ON records(tenant_id, data_source_type, ticket_id)`,
  )
  // 12-11 重复索引清理：scripts/import-feedback-xlsx.cjs 灌库脚本历史上建过
  // idx_records_tenant_src_ticket（同列 partial 唯一索引，WHERE ticket_id IS NOT
  // NULL），被带入生产 auth.db——与上面的 full 唯一索引语义等价（SQLite UNIQUE
  // 对 NULL 不判重，partial 条件不改变冲突判定），每条写白维护两份。此处先确保
  // full 索引存在，再删 partial（DROP 幂等，plan-c/e2e 等无此索引的库 no-op）。
  // 脚本端已同步改为创建同名 full 索引（往返两端同源）。
  db.exec('DROP INDEX IF EXISTS idx_records_tenant_src_ticket')
}

/**
 * 11-17 诊断建议列迁移：api_patrol_diagnoses 加 suggestion 列
 * （LLM 生成的处理建议，随诊断产出；存量行默认 NULL——由重分类脚本补跑）。
 */
function migratePatrolDiagnosesSuggestionColumn(db) {
  const cols = db.prepare('PRAGMA table_info(api_patrol_diagnoses)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('suggestion')) {
    db.exec('ALTER TABLE api_patrol_diagnoses ADD COLUMN suggestion TEXT')
  }
}

/**
 * 11-23 拍板：issue-links verdict 值域扩四值（related/no_issue/no_dissatisfaction/no_action）
 * + verdict_source 来源标注列（llm/manual）。SQLite CHECK 不可改——旧表重建迁移
 * （存量 no_issue 语义 = 今天的 no_dissatisfaction，随迁映射）。
 */
function migrateIssueLinksVerdictV2(db) {
  const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='post_use_report_issue_links'").get()
  if (!schema?.sql || !schema.sql.includes("('related', 'no_issue')")) return
  db.exec('BEGIN')
  try {
    db.exec(`CREATE TABLE post_use_report_issue_links_new (
      issue_id TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN ('visit', 'trace')),
      source_id TEXT NOT NULL,
      source_fingerprint TEXT NOT NULL,
      verdict TEXT NOT NULL CHECK(verdict IN ('related', 'no_issue', 'no_dissatisfaction', 'no_action')),
      verdict_source TEXT NOT NULL DEFAULT 'manual' CHECK(verdict_source IN ('llm', 'manual')),
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (issue_id, source_type, source_id)
    )`)
    // 存量 no_issue → no_dissatisfaction（11-23 语义细分：旧值仅回访可用，语义即"无实际不满"全剔除档）
    db.exec(`INSERT INTO post_use_report_issue_links_new
      (issue_id, source_type, source_id, source_fingerprint,
       verdict, verdict_source, updated_at, updated_by)
      SELECT issue_id, source_type, source_id, source_fingerprint,
       CASE WHEN verdict = 'no_issue' THEN 'no_dissatisfaction' ELSE verdict END,
       'manual', updated_at, updated_by
      FROM post_use_report_issue_links`)
    db.exec('DROP TABLE post_use_report_issue_links')
    db.exec('ALTER TABLE post_use_report_issue_links_new RENAME TO post_use_report_issue_links')
    db.exec('CREATE INDEX IF NOT EXISTS idx_post_use_report_links_source ON post_use_report_issue_links (source_type, source_id)')
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

/**
 * 11-24 拍板：api_patrol_requests 唯一键 V2——(request_date, pool_name, request_id)
 * → 追加 external_row_id 四列。背景：批量校验类接口（preDelete 先例）同 reqId 多子
 * 任务行被旧键去重只剩末行（"末行代表制"），批内混合结果时失败子行被成功末行
 * 整个吞掉（11-23 preDelete stats 94.12% vs 明细失败 0 的矛盾根源）。
 * external_row_id = 上游 CSV 行 id，全库实证逐日 100% 唯一且零空值——子行可靠身份。
 * SQLite UNIQUE 不可改 → 旧表重建迁移（migrateIssueLinksVerdictV2 同型）。
 * 存量行是已去重数据，子行不可恢复（如需恢复走 IMAP 历史重拉，独立决策）；迁移幂等。
 */
function migratePatrolRequestsUniqueV2(db) {
  const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='api_patrol_requests'").get()
  if (!schema?.sql) return
  // 幂等守卫：已是四列键（含 external_row_id）则跳过
  if (schema.sql.includes('UNIQUE(request_date, pool_name, request_id, external_row_id)')) return
  // 旧键守卫：不是三列键形态则不动（防未知形态误迁移）
  if (!schema.sql.includes('UNIQUE(request_date, pool_name, request_id)')) return
  db.exec('BEGIN')
  try {
    db.exec(`CREATE TABLE api_patrol_requests_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      external_row_id INTEGER,
      request_date TEXT NOT NULL,
      pool_name TEXT NOT NULL,
      product_key TEXT,
      request_id TEXT NOT NULL,
      api_path TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      is_success INTEGER NOT NULL,
      duration_ms INTEGER,
      request_time TEXT NOT NULL,
      end_time TEXT,
      biz_category TEXT,
      biz_target TEXT,
      biz_no TEXT,
      error_message TEXT,
      pushed_diagnose TEXT,
      app_id TEXT,
      daily_report TEXT,
      realtime_report TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(request_date, pool_name, request_id, external_row_id)
    )`)
    db.exec(`INSERT INTO api_patrol_requests_new SELECT * FROM api_patrol_requests`)
    db.exec('DROP TABLE api_patrol_requests')
    db.exec('ALTER TABLE api_patrol_requests_new RENAME TO api_patrol_requests')
    db.exec(`CREATE INDEX IF NOT EXISTS idx_patrol_requests_scope
      ON api_patrol_requests(request_date, product_key, api_path)`)
    db.exec(`CREATE INDEX IF NOT EXISTS idx_patrol_requests_compress
      ON api_patrol_requests(request_date, api_path, pool_name, user_name, request_time)`)
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

/**
 * 11-18 确立举措列迁移：api_patrol_failure_groups 加 action_id/established_action/action_schedule 三列
 * （巡检抽屉「确立举措」子模块——与投诉咨询单抽屉同语义：action_id 关联举措库，
 * established_action 手填内容，action_schedule 排期可空=待评估）。
 */
function migratePatrolGroupActionColumns(db) {
  const cols = db.prepare('PRAGMA table_info(api_patrol_failure_groups)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('action_id')) {
    db.exec('ALTER TABLE api_patrol_failure_groups ADD COLUMN action_id TEXT')
  }
  if (!names.has('established_action')) {
    db.exec('ALTER TABLE api_patrol_failure_groups ADD COLUMN established_action TEXT')
  }
  if (!names.has('action_schedule')) {
    db.exec('ALTER TABLE api_patrol_failure_groups ADD COLUMN action_schedule TEXT')
  }
}

/**
 * 竞对·数据不一致清理：dedup_key 7/6段→4段迁移（12-10 拍板 A′）。
 * 键演进：7 段 → 6 段（去 reason）→ 4 段（再去 user_id/资源创建时间）。
 * 剥离依据：reason/ct/user_id 是巡检时点快照会漂移（hed3 实证 ct 一有一空判不同键 → 双行；
 * user_id 510 组全是「空 vs 有值」漏采，真换账号 0 组）。剥离三段转为字段级时效合并。
 * 从 raw_json 重算 4 段键（pool_id|resid|resname|type）。
 * 冲突合并保留优先级（12-10 用户拍板「优先保留有评估/终态的记录」）：
 *   ① 有评估（assess_decision 非空）或已到终态（status≠pending）> ② 纯 pending 未评估；
 *   同级内保最早 id（与导入侧 INSERT OR IGNORE「跳过保最早」语义一致）。
 * 防丢评估边界：先拉后导评估文件场景下评估可能落在晚导入的行——按 id 盲保最早会删掉带评估的行。
 * 被删行的 reason/ct/user_id+user_name 有值段按「空不覆盖」补给保留行（与 insertDirtyRecords 合并语义一致）。
 * 幂等：全表键段数=4 时跳过。
 */
function migrateDirtyDedupKeySixSegments(db) {
  const rows = db.prepare('SELECT id, dedup_key, raw_json, assess_decision, status, reason, resource_create_time, user_id, user_name FROM competitor_dirty_records ORDER BY id').all()
  if (rows.length === 0) return
  // 已全部 4 段 → 幂等跳过（新导入从此都是 4 段；存量 7/6 段才需要迁移）
  const segCount = (k) => String(k || '').split('|').length
  if (rows.every((r) => segCount(r.dedup_key) === 4)) return
  /** 保留优先级：有评估/终态 = 1，纯 pending 未评估 = 0（数值高者保留） */
  const prio = (r) => ((r.assess_decision && String(r.assess_decision).trim() !== '') || String(r.status || 'pending') !== 'pending' ? 1 : 0)
  /** reason 空值判定（与 dirtyDataRepository.isBlankReason 同语义，跨模块 import 成环故内联） */
  const isBlankReason = (v) => { const s = String(v ?? '').trim(); return s === '' || /^[;；]+$/.test(s) }
  const isBlankPlain = (v) => String(v ?? '').trim() === ''
  /** 字段级时效合并（12-10 拍板与 insertDirtyRecords 同语义）：被删行空 → 保保留行；被删行有值 → 覆盖（被删行 id 大 = 更晚导入 = 更新巡检判定） */
  const pick = (keepVal, delVal, isBlank) => (isBlank(delVal) ? keepVal : delVal)
  /** @type {Map<string, { id: number, prio: number, reason: unknown, ct: unknown, userId: unknown, userName: unknown }>} */
  const seen = new Map()
  const toDelete = []
  // 换保留的键更新必须延迟到 toDelete 删除之后执行——dedup_key 是 UNIQUE 列，
  // 被删旧行还占着目标键时先改键会撞约束炸启动（12-10 A′ 修复：两阶段避免 UNIQUE 冲突）
  const deferredKeyUpdates = []
  for (const r of rows) {
    let key
    if (segCount(r.dedup_key) === 4) {
      // 已是 4 段（可能前次迁移已跑）：不重算，直接参与冲突裁决
      key = r.dedup_key
    } else {
      let raw = {}
      try { raw = r.raw_json ? JSON.parse(r.raw_json) : {} } catch { raw = {} }
      key = [
        String(raw.pool_id ?? ''),
        String(raw.resid ?? ''),
        String(raw.resname ?? ''),
        String(raw.type ?? ''),
      ].map((v) => String(v).trim()).join('|')
    }
    const p = prio(r)
    const prev = seen.get(key)
    if (!prev) {
      seen.set(key, { id: r.id, prio: p, reason: r.reason, ct: r.resource_create_time, userId: r.user_id, userName: r.user_name })
      if (key !== r.dedup_key) db.prepare('UPDATE competitor_dirty_records SET dedup_key = ? WHERE id = ?').run(key, r.id)
    } else if (p > prev.prio) {
      // 后行有评估/终态、前行无 → 换保留：被删旧行的有值段按「空不覆盖」补给新保留行
      db.prepare('UPDATE competitor_dirty_records SET reason = ?, resource_create_time = ?, user_id = ?, user_name = ? WHERE id = ?')
        .run(
          pick(r.reason, prev.reason, isBlankReason),
          pick(r.resource_create_time, prev.ct, isBlankPlain),
          pick(r.user_id, prev.userId, isBlankPlain),
          pick(r.user_name, prev.userName, isBlankPlain),
          r.id,
        )
      if (key !== r.dedup_key) deferredKeyUpdates.push({ id: r.id, key })
      seen.set(key, {
        id: r.id, prio: p,
        reason: pick(r.reason, prev.reason, isBlankReason),
        ct: pick(r.resource_create_time, prev.ct, isBlankPlain),
        userId: pick(r.user_id, prev.userId, isBlankPlain),
        userName: pick(r.user_name, prev.userName, isBlankPlain),
      })
      toDelete.push(prev.id)
    } else {
      // 保留行不动键与评估；本行（被删）有值段按「空不覆盖」补给保留行
      db.prepare('UPDATE competitor_dirty_records SET reason = ?, resource_create_time = ?, user_id = ?, user_name = ? WHERE id = ?')
        .run(
          pick(prev.reason, r.reason, isBlankReason),
          pick(prev.ct, r.resource_create_time, isBlankPlain),
          pick(prev.userId, r.user_id, isBlankPlain),
          pick(prev.userName, r.user_name, isBlankPlain),
          prev.id,
        )
      seen.set(key, {
        id: prev.id, prio: prev.prio,
        reason: pick(prev.reason, r.reason, isBlankReason),
        ct: pick(prev.ct, r.resource_create_time, isBlankPlain),
        userId: pick(prev.userId, r.user_id, isBlankPlain),
        userName: pick(prev.userName, r.user_name, isBlankPlain),
      })
      toDelete.push(r.id)
    }
  }
  const del = db.prepare('DELETE FROM competitor_dirty_records WHERE id = ?')
  for (const id of toDelete) del.run(id)
  // 两阶段收尾：被删行全部清场后，再给换保留的新保留行补键（UNIQUE 安全）
  const updKey = db.prepare('UPDATE competitor_dirty_records SET dedup_key = ? WHERE id = ?')
  for (const u of deferredKeyUpdates) updKey.run(u.key, u.id)
}

/**
 * 竞对·数据不一致清理：评估/结果两段式字段（12-09 五态流程重设计）。
 * assess_* = 评估段（纳入/不予 + 备注）；status_note = 结果段备注（status_updated_* 沿用为结果段人/时间）。
 */
function migrateDirtyAssessColumns(db) {
  const cols = db.prepare('PRAGMA table_info(competitor_dirty_records)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('assess_decision')) {
    db.exec("ALTER TABLE competitor_dirty_records ADD COLUMN assess_decision TEXT")
  }
  if (!names.has('assess_note')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN assess_note TEXT')
  }
  if (!names.has('assess_by')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN assess_by TEXT')
  }
  if (!names.has('assess_at')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN assess_at TEXT')
  }
  if (!names.has('status_note')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN status_note TEXT')
  }
}

/**
 * 竞对·数据不一致清理：复现警示字段（12-17 拍板）。
 * 「已清理」记录在后续拉取/导入中再次出现 = 疑似清理不彻底 → 打复现标签（叠加在 cleaned 之上，
 * status 不改判）。recurring=1 为警示标记；count 按 recurring_last_seen_at 本地日期去重累计（D7）；
 * 唯一清除出口 = 「确认已清理」（人工复核，recurring_confirmed_* 留痕）；admin 重置顺带清零。
 */
function migrateDirtyRecurringColumns(db) {
  const cols = db.prepare('PRAGMA table_info(competitor_dirty_records)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('recurring')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN recurring INTEGER NOT NULL DEFAULT 0')
  }
  if (!names.has('recurring_count')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN recurring_count INTEGER NOT NULL DEFAULT 0')
  }
  if (!names.has('recurring_last_seen_at')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN recurring_last_seen_at TEXT NOT NULL DEFAULT \'\'')
  }
  if (!names.has('recurring_confirmed_by')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN recurring_confirmed_by TEXT NOT NULL DEFAULT \'\'')
  }
  if (!names.has('recurring_confirmed_at')) {
    db.exec('ALTER TABLE competitor_dirty_records ADD COLUMN recurring_confirmed_at TEXT NOT NULL DEFAULT \'\'')
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_dirty_recurring ON competitor_dirty_records(recurring)')
}

/**
 * 11-18 人工修正根因列迁移：api_patrol_failure_groups 加 root_cause_l1_manual/root_cause_l2_manual/real_root_cause 三列。
 * 人工修正值独立存储不覆盖 LLM 判定（root_cause_l1/l2 保持原判）——两值并存可对比，
 * 是后续统计 LLM 准确率的数据基础；real_root_cause 补历史丢数据洞（前端旧版收了但 UPDATE 没存）。
 */
function migratePatrolGroupManualCauseColumns(db) {
  const cols = db.prepare('PRAGMA table_info(api_patrol_failure_groups)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('root_cause_l1_manual')) {
    db.exec('ALTER TABLE api_patrol_failure_groups ADD COLUMN root_cause_l1_manual TEXT')
  }
  if (!names.has('root_cause_l2_manual')) {
    db.exec('ALTER TABLE api_patrol_failure_groups ADD COLUMN root_cause_l2_manual TEXT')
  }
  if (!names.has('real_root_cause')) {
    db.exec('ALTER TABLE api_patrol_failure_groups ADD COLUMN real_root_cause TEXT')
  }
  const dcols = db.prepare('PRAGMA table_info(api_patrol_diagnoses)').all()
  const dnames = new Set(dcols.map((c) => c.name))
  if (!dnames.has('action_reason')) {
    db.exec('ALTER TABLE api_patrol_diagnoses ADD COLUMN action_reason TEXT')
  }
}

/**
 * 11-17 五段结构化列迁移：api_patrol_diagnoses 加 direct_cause/evidence/root_cause_source
 * （LLM 结构化诊断五段之直接原因/关键证据 + 根因来源标注 llm|rule；存量行默认 NULL）。
 */
function migratePatrolDiagnosesFiveSegColumns(db) {
  const cols = db.prepare('PRAGMA table_info(api_patrol_diagnoses)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('direct_cause')) {
    db.exec('ALTER TABLE api_patrol_diagnoses ADD COLUMN direct_cause TEXT')
  }
  if (!names.has('evidence')) {
    db.exec('ALTER TABLE api_patrol_diagnoses ADD COLUMN evidence TEXT')
  }
  if (!names.has('root_cause_source')) {
    db.exec("ALTER TABLE api_patrol_diagnoses ADD COLUMN root_cause_source TEXT")
  }
}

function migratePostUseJiraAssigneeColumns(db) {
  const cols = db.prepare('PRAGMA table_info(post_use_jira_items)').all()
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('assignee_id')) {
    db.exec(`
      ALTER TABLE post_use_jira_items ADD COLUMN assignee_id TEXT NOT NULL DEFAULT '';
      ALTER TABLE post_use_jira_items ADD COLUMN assignee_name TEXT NOT NULL DEFAULT '';
    `)
    // 从 payload 里回填已有记录的 assignee 字段
    const rows = db.prepare('SELECT id, payload FROM post_use_jira_items').all()
    const stmt = db.prepare(
      `UPDATE post_use_jira_items SET assignee_id = ?, assignee_name = ? WHERE id = ?`,
    )
    const tx = db.transaction((items) => {
      for (const row of items) {
        try {
          const item = JSON.parse(row.payload)
          stmt.run(
            String(item?.assigneeId || '').trim(),
            String(item?.assigneeName || '').trim(),
            row.id,
          )
        } catch {
          stmt.run('', '', row.id)
        }
      }
    })
    tx(rows)
  }
}

function migrateActionItemSourceColumn(db) {
  const cols = db.prepare('PRAGMA table_info(action_items)').all()
  // 全新库表尚未创建：主 exec 会直接建带 source 列的新表，此处跳过
  if (!cols.length) return
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('source')) {
    db.exec(`ALTER TABLE action_items ADD COLUMN source TEXT NOT NULL DEFAULT 'ticket';`)
  }
}

/**
 * 2026-11-09 收件人群组加抄送人列：存量库补 cc_emails_json（新库主 exec 直接建带列）。
 * 旧群组数据 cc 天然空数组，读侧零兼容包袱。
 */
function migrateMailGroupCcColumn(db) {
  const cols = db.prepare('PRAGMA table_info(mail_recipient_groups)').all()
  if (!cols.length) return
  const names = new Set(cols.map((c) => c.name))
  if (!names.has('cc_emails_json')) {
    db.exec(`ALTER TABLE mail_recipient_groups ADD COLUMN cc_emails_json TEXT NOT NULL DEFAULT '[]';`)
  }
}

/**
 * 2026-12-17 留观问题 last_seen_at 口径变更：关联动作时刻 → 关联记录最近数据周期（YYYY-MM）。
 * 存量 issue 的冗余列按新口径一次性重算；写入口（refreshIssueAggregatesWithin）已同步改口径，
 * 之后新增/变更的 link 自然按新口径维护。纯 SQL 重算，不 import observationRepository——
 * 本模块被它经 db.js 间接依赖，静态互导会成环。
 */
function migrateObservationLastSeenToMonth(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_OBSERVATION_LAST_SEEN_MONTH)
  if (done) return
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('observation_issues', 'observation_issue_links')`).all()
  if (tables.length < 2) {
    // 表尚未建：主 exec 建表后首次写入即走新口径，无需重算；直接落标记
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      META_KEY_OBSERVATION_LAST_SEEN_MONTH,
      JSON.stringify({ recalculated: 0, at: new Date().toISOString() }),
    )
    return
  }
  const result = db
    .prepare(
      `UPDATE observation_issues
       SET last_seen_at = COALESCE((
         SELECT MAX(r.import_month)
         FROM observation_issue_links l
         JOIN records r ON r.id = l.record_id
         WHERE l.issue_id = observation_issues.id AND l.link_status = 'confirmed'
           AND r.import_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
       ), '')
       WHERE last_seen_at = '' OR last_seen_at NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'`,
    )
    .run()
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_OBSERVATION_LAST_SEEN_MONTH,
    JSON.stringify({ recalculated: result.changes, at: new Date().toISOString() }),
  )
}

/**
 * 2026-12-19 留观问题 first_seen_at 口径变更：关联动作时刻 → 关联记录最早数据周期（YYYY-MM），
 * 与 last_seen_at 同口径（此前两列一个按数据月份、一个按操作时间）。存量 issue 一次性重算；
 * 写入口（refreshIssueAggregatesWithin）已同步改口径。纯 SQL，不 import observationRepository（同上）。
 * 只重算仍为非 'YYYY-MM' 形态的行，迁移幂等由 META_KEY 保证。
 */
function migrateObservationFirstSeenToMonth(db) {
  const done = db.prepare('SELECT value FROM meta WHERE key = ?').get(META_KEY_OBSERVATION_FIRST_SEEN_MONTH)
  if (done) return
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('observation_issues', 'observation_issue_links')`).all()
  if (tables.length < 2) {
    db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
      META_KEY_OBSERVATION_FIRST_SEEN_MONTH,
      JSON.stringify({ recalculated: 0, at: new Date().toISOString() }),
    )
    return
  }
  const result = db
    .prepare(
      `UPDATE observation_issues
       SET first_seen_at = COALESCE((
         SELECT MIN(r.import_month)
         FROM observation_issue_links l
         JOIN records r ON r.id = l.record_id
         WHERE l.issue_id = observation_issues.id AND l.link_status = 'confirmed'
           AND r.import_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'
       ), '')
       WHERE first_seen_at = '' OR first_seen_at NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'`,
    )
    .run()
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(
    META_KEY_OBSERVATION_FIRST_SEEN_MONTH,
    JSON.stringify({ recalculated: result.changes, at: new Date().toISOString() }),
  )
}

export function initBusinessSchema() {
  const db = getDb()
  // 补列迁移必须先于主 exec：旧库 action_items 缺 source 列时，
  // 主 exec 里的 idx_action_items_source 索引会因 no such column 失败
  migrateActionItemSourceColumn(db)
  migrateMailGroupCcColumn(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      id TEXT PRIMARY KEY,
      insight_period_id TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_snapshots_period ON snapshots(insight_period_id);

    CREATE TABLE IF NOT EXISTS analysis_runs (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE,
      insight_period_id TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_analysis_runs_period ON analysis_runs(insight_period_id);

    CREATE TABLE IF NOT EXISTS insight_rebuild_jobs (
      id TEXT PRIMARY KEY,
      insight_period_id TEXT NOT NULL,
      idempotency_key TEXT,
      status TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_insight_rebuild_jobs_period ON insight_rebuild_jobs(insight_period_id);
    CREATE INDEX IF NOT EXISTS idx_insight_rebuild_jobs_idempotency ON insight_rebuild_jobs(idempotency_key);

    CREATE TABLE IF NOT EXISTS insight_snapshot_dirty_periods (
      insight_period_id TEXT PRIMARY KEY,
      generation INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_insight_snapshot_dirty_updated ON insight_snapshot_dirty_periods(updated_at);

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      debug INTEGER NOT NULL DEFAULT 0,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);

    CREATE TABLE IF NOT EXISTS tag_candidates (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      tag_type TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tag_candidates_status ON tag_candidates(status);
    CREATE INDEX IF NOT EXISTS idx_tag_candidates_type ON tag_candidates(tag_type);

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      username TEXT NOT NULL,
      action TEXT NOT NULL,
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC);

    CREATE TABLE IF NOT EXISTS action_items (
      id TEXT PRIMARY KEY,
      product_key TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'ticket',
      first_proposed_at TEXT NOT NULL DEFAULT '',
      schedule_at TEXT NOT NULL DEFAULT '',
      warning_level TEXT NOT NULL DEFAULT 'none',
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_action_items_product ON action_items(product_key);
    CREATE INDEX IF NOT EXISTS idx_action_items_status ON action_items(status);
    CREATE INDEX IF NOT EXISTS idx_action_items_source ON action_items(source);
    CREATE INDEX IF NOT EXISTS idx_action_items_first_proposed ON action_items(first_proposed_at);

    CREATE TABLE IF NOT EXISTS message_bottles (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      username TEXT NOT NULL,
      content TEXT NOT NULL,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      progress TEXT NOT NULL DEFAULT '待处理',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_ticket_review (
      user_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('manual', 'save')),
      marked_at TEXT NOT NULL,
      PRIMARY KEY (user_id, record_id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_ticket_review_user
      ON user_ticket_review (user_id, marked_at DESC);
    CREATE INDEX IF NOT EXISTS idx_message_bottles_created ON message_bottles(created_at DESC);

    CREATE TABLE IF NOT EXISTS complaint_cause_review_archive (
      id TEXT PRIMARY KEY,
      record_id TEXT NOT NULL,
      ticket_id TEXT NOT NULL DEFAULT '',
      decision TEXT NOT NULL CHECK(decision IN ('agree', 'reject')),
      decided_at TEXT NOT NULL,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_complaint_cause_review_archive_decided
      ON complaint_cause_review_archive (decided_at DESC);
    CREATE INDEX IF NOT EXISTS idx_complaint_cause_review_archive_ticket
      ON complaint_cause_review_archive (ticket_id);

    CREATE TABLE IF NOT EXISTS requirement_ticket_progress (
      ticket_id TEXT PRIMARY KEY,
      product TEXT NOT NULL DEFAULT '',
      schedule_at TEXT NOT NULL DEFAULT '',
      workflow_status TEXT NOT NULL DEFAULT '',
      imported_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_requirement_ticket_progress_product
      ON requirement_ticket_progress (product);
    CREATE INDEX IF NOT EXISTS idx_requirement_ticket_progress_workflow_status
      ON requirement_ticket_progress (workflow_status);

    CREATE TABLE IF NOT EXISTS requirement_status_mapping (
      workflow_status TEXT PRIMARY KEY,
      maps_to_action_status TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
      created_by_user_id TEXT,
      created_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_used_at TEXT,
      expires_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys(key_prefix);
    CREATE INDEX IF NOT EXISTS idx_api_keys_status ON api_keys(status);

    CREATE TABLE IF NOT EXISTS post_use_callback_decisions (
      item_key TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    );

    -- 2026-11-04 需求8：省代表回访"已纳入"标记（导出/发送即标记，不可逆，独立于 decisions/归档表）
    CREATE TABLE IF NOT EXISTS post_use_visit_dispatch (
      item_key TEXT PRIMARY KEY,
      source_type TEXT NOT NULL DEFAULT '',
      dispatched_via TEXT NOT NULL DEFAULT '',
      dispatched_at TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS post_use_jira_items (
      id TEXT PRIMARY KEY,
      item_key TEXT NOT NULL UNIQUE,
      import_month TEXT NOT NULL DEFAULT '',
      customer_name TEXT NOT NULL DEFAULT '',
      customer_code TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '待处理',
      assignee_id TEXT NOT NULL DEFAULT '',
      assignee_name TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_post_use_jira_items_month ON post_use_jira_items(import_month);
    CREATE INDEX IF NOT EXISTS idx_post_use_jira_items_product ON post_use_jira_items(product_name);
    CREATE INDEX IF NOT EXISTS idx_post_use_jira_items_status ON post_use_jira_items(status);
    CREATE INDEX IF NOT EXISTS idx_post_use_jira_items_updated ON post_use_jira_items(updated_at DESC);

    CREATE TABLE IF NOT EXISTS post_use_attachments (
      id TEXT PRIMARY KEY,
      owner_type TEXT NOT NULL CHECK(owner_type IN ('trace', 'visit')),
      owner_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      storage_key TEXT NOT NULL UNIQUE,
      uploaded_by_user_id TEXT,
      uploaded_by_username TEXT NOT NULL DEFAULT '',
      uploaded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_post_use_attachments_owner
      ON post_use_attachments(owner_type, owner_id, uploaded_at DESC);

    CREATE TABLE IF NOT EXISTS post_use_attachment_uploads (
      id TEXT PRIMARY KEY,
      owner_type TEXT NOT NULL CHECK(owner_type IN ('trace', 'visit')),
      owner_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      received_bytes INTEGER NOT NULL DEFAULT 0,
      uploaded_by_user_id TEXT,
      uploaded_by_username TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_post_use_attachment_uploads_created
      ON post_use_attachment_uploads(created_at);

    CREATE TABLE IF NOT EXISTS post_use_report_issue_links (
      issue_id TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN ('visit', 'trace')),
      source_id TEXT NOT NULL,
      source_fingerprint TEXT NOT NULL,
      verdict TEXT NOT NULL CHECK(verdict IN ('related', 'no_issue', 'no_dissatisfaction', 'no_action')),
      verdict_source TEXT NOT NULL DEFAULT 'manual' CHECK(verdict_source IN ('llm', 'manual')),
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (issue_id, source_type, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_post_use_report_links_source
      ON post_use_report_issue_links (source_type, source_id);

    CREATE TABLE IF NOT EXISTS post_use_report_drafts (
      report_key TEXT NOT NULL,
      product_name TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (report_key, product_name)
    );

    CREATE TABLE IF NOT EXISTS knowledge_bases (
      product_key TEXT PRIMARY KEY,
      product_name TEXT NOT NULL DEFAULT '',
      export_date TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL,
      uploaded_by_user_id TEXT,
      uploaded_by_username TEXT NOT NULL DEFAULT '',
      uploaded_at TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS assistant_threads (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_threads_user
      ON assistant_threads (user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS assistant_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      role TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assistant_messages_thread
      ON assistant_messages (thread_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS mail_channels (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      data_source_type TEXT NOT NULL UNIQUE,
      host TEXT NOT NULL,
      port INTEGER NOT NULL,
      secure INTEGER NOT NULL DEFAULT 1,
      username TEXT NOT NULL DEFAULT '',
      password TEXT NOT NULL DEFAULT '',
      from_address TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mail_recipient_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      emails_json TEXT NOT NULL DEFAULT '[]',
      cc_emails_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mail_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      preset INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS observation_issues (
      id TEXT PRIMARY KEY,
      product_key TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'watching'
        CHECK(status IN ('watching', 'promoted', 'archived')),
      title TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      occurrence_count INTEGER NOT NULL DEFAULT 0,
      first_seen_at TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_obs_issues_product ON observation_issues(product_key);
    CREATE INDEX IF NOT EXISTS idx_obs_issues_status ON observation_issues(status);
    CREATE INDEX IF NOT EXISTS idx_obs_issues_last_seen ON observation_issues(last_seen_at DESC);

    CREATE TABLE IF NOT EXISTS observation_issue_links (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      record_data_source TEXT NOT NULL DEFAULT ''
        CHECK(record_data_source IN ('', 'complaint_ticket', 'consultation_ticket', 'post_use_rating')),
      ticket_id TEXT NOT NULL DEFAULT '',
      link_status TEXT NOT NULL DEFAULT 'confirmed'
        CHECK(link_status IN ('confirmed', 'pending_suggest', 'dismissed')),
      link_source TEXT NOT NULL DEFAULT 'manual'
        CHECK(link_source IN ('manual', 'auto_match', 'auto_anchor')),
      match_confidence TEXT NOT NULL DEFAULT ''
        CHECK(match_confidence IN ('', 'high', 'medium', 'low')),
      match_reason TEXT NOT NULL DEFAULT '',
      matched_excerpt TEXT NOT NULL DEFAULT '',
      proposed_at TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      UNIQUE(issue_id, record_id)
      -- 级联删除由 observationRepository.deleteIssue 事务内显式执行（本库未开启 PRAGMA foreign_keys，FK 声明不生效，故不声明）
    );
    CREATE INDEX IF NOT EXISTS idx_obs_links_issue ON observation_issue_links(issue_id);
    CREATE INDEX IF NOT EXISTS idx_obs_links_record ON observation_issue_links(record_id);
    CREATE INDEX IF NOT EXISTS idx_obs_links_status ON observation_issue_links(link_status);

    -- ── 举一反三（generalization）四表 · docs/DESIGN-20261102-1.md §2 ──
    CREATE TABLE IF NOT EXISTS generalization_issues (
      id TEXT PRIMARY KEY,
      product_key TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'in_progress'
        CHECK(status IN ('in_progress', 'completed', 'terminated')),
      title TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',            -- 可介入原因范畴（domain 枚举六选一）
      scope TEXT NOT NULL DEFAULT '',               -- '' | multi_scenario | cross_product
      root_cause TEXT NOT NULL DEFAULT '',          -- 根因分析（创建可空，Tab 编辑必填）
      optimization TEXT NOT NULL DEFAULT '',        -- 优化方案（创建可空，Tab 编辑必填）
      origin_action_id TEXT NOT NULL DEFAULT '',    -- 首个创建它的举措（视觉回链；多对一反查走 action_refs）
      occurrence_count INTEGER NOT NULL DEFAULT 0,  -- 冗余；links(confirmed) 为真源
      first_seen_at TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',           -- keywords/notes
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_gen_issues_product ON generalization_issues(product_key);
    CREATE INDEX IF NOT EXISTS idx_gen_issues_status ON generalization_issues(status);
    CREATE INDEX IF NOT EXISTS idx_gen_issues_category ON generalization_issues(category);
    CREATE INDEX IF NOT EXISTS idx_gen_issues_last_seen ON generalization_issues(last_seen_at DESC);

    CREATE TABLE IF NOT EXISTS generalization_issue_links (
      id TEXT PRIMARY KEY,
      issue_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      record_data_source TEXT NOT NULL DEFAULT ''
        CHECK(record_data_source IN ('', 'complaint_ticket', 'consultation_ticket', 'post_use_rating')),
      ticket_id TEXT NOT NULL DEFAULT '',
      link_status TEXT NOT NULL DEFAULT 'confirmed'
        CHECK(link_status IN ('confirmed', 'pending_suggest', 'dismissed')),
      link_source TEXT NOT NULL DEFAULT 'manual'
        CHECK(link_source IN ('manual', 'auto_match', 'auto_anchor')),
      match_confidence TEXT NOT NULL DEFAULT ''
        CHECK(match_confidence IN ('', 'high', 'medium', 'low')),
      match_reason TEXT NOT NULL DEFAULT '',
      matched_excerpt TEXT NOT NULL DEFAULT '',
      proposed_at TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT NOT NULL DEFAULT '',
      reviewed_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      UNIQUE(issue_id, record_id)
      -- 级联删除由 generalizationRepository.deleteIssue 事务内显式执行（同 observation 惯例，不声明 FK）
    );
    CREATE INDEX IF NOT EXISTS idx_gen_links_issue ON generalization_issue_links(issue_id);
    CREATE INDEX IF NOT EXISTS idx_gen_links_record ON generalization_issue_links(record_id);
    CREATE INDEX IF NOT EXISTS idx_gen_links_status ON generalization_issue_links(link_status);

    CREATE TABLE IF NOT EXISTS generalization_hints (
      id TEXT PRIMARY KEY,                          -- record_id 即键：一单最多一条建议
      payload TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS generalization_issue_action_refs (
      issue_id TEXT NOT NULL,
      action_item_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('created', 'linked')),
      created_at TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (issue_id, action_item_id)
    );
    CREATE INDEX IF NOT EXISTS idx_gen_action_refs_action ON generalization_issue_action_refs(action_item_id);

    -- ── API 巡检四表 · docs/DESIGN-API巡检.md §2（2026-11-07 M1）──
    CREATE TABLE IF NOT EXISTS api_patrol_stats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stat_date TEXT NOT NULL,
      product_key TEXT NOT NULL,
      pool_name TEXT NOT NULL,
      metric_name TEXT NOT NULL,
      api_path TEXT NOT NULL,
      biz_type TEXT NOT NULL,
      success_rate REAL NOT NULL,
      duration_normal_ratio REAL,
      avg_duration TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(stat_date, product_key, pool_name, api_path, metric_name)
    );
    CREATE INDEX IF NOT EXISTS idx_patrol_stats_date ON api_patrol_stats(stat_date, product_key);

    CREATE TABLE IF NOT EXISTS api_patrol_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      external_row_id INTEGER,
      request_date TEXT NOT NULL,
      pool_name TEXT NOT NULL,
      product_key TEXT,                -- 空接口名行归属无从判定（底稿3.1），允许 NULL
      request_id TEXT NOT NULL,
      api_path TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      is_success INTEGER NOT NULL,
      duration_ms INTEGER,
      request_time TEXT NOT NULL,
      end_time TEXT,
      biz_category TEXT,
      biz_target TEXT,
      biz_no TEXT,
      error_message TEXT,
      pushed_diagnose TEXT,
      app_id TEXT,
      daily_report TEXT,
      realtime_report TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(request_date, pool_name, request_id, external_row_id)
    );
    CREATE INDEX IF NOT EXISTS idx_patrol_requests_scope
      ON api_patrol_requests(request_date, product_key, api_path);
    CREATE INDEX IF NOT EXISTS idx_patrol_requests_compress
      ON api_patrol_requests(request_date, api_path, pool_name, user_name, request_time);

    CREATE TABLE IF NOT EXISTS api_patrol_failure_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_date TEXT NOT NULL,
      product_key TEXT NOT NULL,
      pool_name TEXT NOT NULL,
      api_path TEXT NOT NULL,
      metric_name TEXT NOT NULL,
      user_name TEXT NOT NULL,
      first_request_id TEXT NOT NULL,
      first_request_time TEXT NOT NULL,
      pre_compress_count INTEGER NOT NULL,
      suppressed_request_ids TEXT NOT NULL DEFAULT '[]',
      customer_type TEXT NOT NULL,
      root_cause_l1 TEXT,
      root_cause_l2 TEXT,
      product_action_status TEXT NOT NULL DEFAULT 'pending_diagnosis',
      assignee TEXT,
      root_cause_confirmed TEXT,
      measure_feedback TEXT,
      feedback_by TEXT,
      feedback_at TEXT,
      action_id TEXT,
      established_action TEXT,
      action_schedule TEXT,
      root_cause_l1_manual TEXT,
      root_cause_l2_manual TEXT,
      real_root_cause TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(group_date, product_key, pool_name, api_path, user_name, first_request_id)
    );
    CREATE INDEX IF NOT EXISTS idx_patrol_groups_cause_stats
      ON api_patrol_failure_groups(group_date, product_key, root_cause_l1);
    CREATE INDEX IF NOT EXISTS idx_patrol_groups_status
      ON api_patrol_failure_groups(product_action_status);

    CREATE TABLE IF NOT EXISTS api_patrol_diagnoses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      failure_group_id INTEGER NOT NULL,
      request_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'success', 'failed')),
      tool_name TEXT,
      mcp_raw_response TEXT,
      final_conclusion TEXT,
      root_cause_l1 TEXT,
      root_cause_l2 TEXT,
      suggestion TEXT,
      direct_cause TEXT,
      evidence TEXT,
      root_cause_source TEXT,
      action_reason TEXT,
      diagnosed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_patrol_diag_group ON api_patrol_diagnoses(failure_group_id);
    CREATE INDEX IF NOT EXISTS idx_patrol_diag_status ON api_patrol_diagnoses(status);

    -- ── 竞对保障·数据不一致清理 · docs/DESIGN-竞对保障数据不一致清理.md §2.1（2026-12-08）──
    CREATE TABLE IF NOT EXISTS competitor_dirty_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedup_key TEXT NOT NULL UNIQUE,
      pool_id TEXT NOT NULL DEFAULT '',
      "group" TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL DEFAULT '',
      main_type TEXT NOT NULL DEFAULT '',
      resid TEXT NOT NULL DEFAULT '',
      resname TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      user_name TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL DEFAULT '',
      user_create_time TEXT NOT NULL DEFAULT '',
      resource_create_time TEXT NOT NULL DEFAULT '',
      customer_name TEXT NOT NULL DEFAULT '',
      customer_id TEXT NOT NULL DEFAULT '',
      pool_name TEXT NOT NULL DEFAULT '',
      region TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'ignored', 'cleaned', 'uncleanable')),
      status_updated_by TEXT NOT NULL DEFAULT '',
      status_updated_at TEXT NOT NULL DEFAULT '',
      pushed_at TEXT NOT NULL DEFAULT '',
      email_date TEXT NOT NULL DEFAULT '',
      raw_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_dirty_status ON competitor_dirty_records(status);
    CREATE INDEX IF NOT EXISTS idx_dirty_pushed_at ON competitor_dirty_records(pushed_at);
    CREATE INDEX IF NOT EXISTS idx_dirty_main_type ON competitor_dirty_records(main_type);
  `)
  migrateRecordsIndexColumns(db)
  // 12-07 202 阻塞修复（A 方案）：listRecords 的 ORDER BY import_month DESC, id ASC
  // 是混合方向复合排序，单列 idx_records_import_month 覆盖不了 → SQLite 每页对
  // 全窗 5.7 万行（payload 均 1.4KB）做临时 B-tree 排序再 OFFSET 丢弃，44 页
  // 分页把排序重复 44 遍（实测单页 1.74s vs 走本索引 0.014s，125 倍差）——
  // 聚题触发后全 API 暗窗 157s 的根因（EXPLAIN: USE TEMP B-TREE FOR RIGHT PART
  // OF ORDER BY）。全站分页请求同受益。
  // 落点必须在 migrateRecordsIndexColumns 之后：新库 records 建表仅两列，
  // import_month 由该迁移补列——索引先于补列会让新库启动即炸（红测两次实证）。
  db.exec('CREATE INDEX IF NOT EXISTS idx_records_month_desc_id ON records(import_month DESC, id ASC)')
  // 12-11 深分页性能修复（副本实测 12 倍）：类型过滤 + 分页查询（listRecords 的
  // dataSourceType(s) IN + import_month 范围 + ORDER BY import_month DESC, id ASC）
  // 原走 idx_records_source + TEMP B-TREE 全窗排序——offset 越深越慢（用后即评
  // 单月 2.5 万行实测 offset=24000 达 2.7s/页，25 页拉取 47.6s）。本复合索引
  // 让单类型查询免排序免深扫（实测回落到 70~86ms/页）；多类型 IN 查询仍做段间
  // 归并（排序范围从全窗缩到命中行）。COUNT 类查询改选本索引成为 COVERING
  // INDEX（更快）。写开销 +15%（0.036→0.041ms/条，实测）。
  // 落点约束同上：含 data_source_type（补列），必须在 migrateRecordsIndexColumns
  // 之后。partial 起始（tenant_id 不进索引列）对类型过滤无影响。
  db.exec('CREATE INDEX IF NOT EXISTS idx_records_source_month ON records(data_source_type, import_month DESC, id ASC)')
  migrateRecordsTicketIdColumn(db)
  migratePatrolDiagnosesSuggestionColumn(db)
  migratePatrolRequestsUniqueV2(db)
  migrateIssueLinksVerdictV2(db)
  migratePatrolGroupActionColumns(db)
  migrateDirtyAssessColumns(db)
  migrateDirtyRecurringColumns(db)
  migrateDirtyDedupKeySixSegments(db)
  migratePatrolGroupManualCauseColumns(db)
  migratePatrolDiagnosesFiveSegColumns(db)
  // 记录变更游标与工单写入同事务提交。触发器覆盖单条、批量、替换和删除入口。
  db.exec(`
    CREATE TABLE IF NOT EXISTS record_changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id TEXT NOT NULL,
      old_source_type TEXT,
      new_source_type TEXT,
      old_import_month TEXT,
      new_import_month TEXT
    );
    CREATE TRIGGER IF NOT EXISTS record_changes_insert AFTER INSERT ON records BEGIN
      INSERT INTO record_changes (record_id, new_source_type, new_import_month)
      VALUES (NEW.id, NEW.data_source_type, NEW.import_month);
    END;
    CREATE TRIGGER IF NOT EXISTS record_changes_update AFTER UPDATE ON records BEGIN
      INSERT INTO record_changes (record_id, old_source_type, new_source_type, old_import_month, new_import_month)
      VALUES (NEW.id, OLD.data_source_type, NEW.data_source_type, OLD.import_month, NEW.import_month);
    END;
    CREATE TRIGGER IF NOT EXISTS record_changes_delete AFTER DELETE ON records BEGIN
      INSERT INTO record_changes (record_id, old_source_type, old_import_month)
      VALUES (OLD.id, OLD.data_source_type, OLD.import_month);
    END;
  `)
  migratePostUseJiraAssigneeColumns(db)
  migrateLegacyDcProductKeys(db)
  migrateProductCatalogCanonicalKeys(db)
  migrateSharedBandwidthToEipSpec(db)
  migrateSlbBuiltinJourneysInMeta(db)
  migrateBuiltinJourneysV2InMeta(db)
  migrateSharedTagsV2(db)
  migrateSharedTagsV3(db)
  migrateApiPatrolSeeds(db)
  migrateObservationLastSeenToMonth(db)
  migrateObservationFirstSeenToMonth(db)
}

export { META_KEY_STORAGE_INIT }
