#!/usr/bin/env node
/**
 * 12-04 配额域定义收紧——存量重打标迁移脚本
 *
 * 背景：intentExtractor DOMAIN_SIGNALS 收紧（4dff50a）——限速/限流→性能、
 * 轻载/灰度→资源开通。存量 428 条工单 problemType=配额与权限申请 但新口径
 * 判为其他域。用户拍板「同步重打标存量」。
 *
 * 安全边界（真库实证）：
 * - 受影响集合 = 投诉/咨询工单 ∧ problemType=配额与权限申请 ∧ 新口径≠配额
 * - manualTagFields 含 problemType 的锁定记录：0 条（纯自动打标产物）
 * - 不动用后即评（problemType 全空，无此维度）
 *
 * 用法：
 *   node scripts/migrate-quota-domain-retag.mjs --dry-run   # 只统计+样本，不写库
 *   node scripts/migrate-quota-domain-retag.mjs             # 备份表 + 落盘迁移
 */
import Database from 'better-sqlite3'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { extractIntent } from '../src/lib/ticketAnalysis/intentExtractor.js'

const dryRun = process.argv.includes('--dry-run')
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DB_PATH = path.join(ROOT, 'server/data/auth.db')
const BACKUP_TABLE = 'records_backup_quota_retag_20261204'

const db = new Database(DB_PATH)
db.pragma('journal_mode = WAL')

const rows = db.prepare(
  "SELECT id, payload FROM records WHERE data_source_type IN ('complaint_ticket','consultation_ticket')",
).all()

const affected = []
for (const r of rows) {
  const p = JSON.parse(r.payload)
  if (p.problemType !== '配额与权限申请') continue
  if (Array.isArray(p.manualTagFields) && p.manualTagFields.includes('problemType')) continue // 人工锁定不动
  const text = String(p.rawText || p.customerRequest || p.title || '').slice(0, 500)
  if (!text.trim()) continue
  const newDomain = extractIntent(text).domain
  if (newDomain && newDomain !== '配额与权限申请') affected.push({ id: r.id, payload: p, newDomain, text })
}

const dist = {}
for (const item of affected) dist[item.newDomain] = (dist[item.newDomain] || 0) + 1

console.log(`受影响存量: ${affected.length} 条`)
console.log('新归属分布:', JSON.stringify(dist))
console.log('--- 样本（前 8 条）---')
for (const item of affected.slice(0, 8)) {
  console.log(`· ${item.id} → ${item.newDomain} | ${item.text.replace(/\s+/g, ' ').slice(0, 60)}`)
}

if (dryRun) {
  console.log('\n[dry-run] 未写库。去掉 --dry-run 执行迁移。')
  process.exit(0)
}

if (!affected.length) {
  console.log('无需迁移。')
  process.exit(0)
}

// ① 备份受影响行（可回滚）——db.exec 不支持参数绑定，用 prepare 建+插
db.exec(`DROP TABLE IF EXISTS ${BACKUP_TABLE}`)
db.exec(`CREATE TABLE ${BACKUP_TABLE} (id TEXT PRIMARY KEY, payload TEXT NOT NULL, import_month TEXT NOT NULL DEFAULT '', data_source_type TEXT NOT NULL DEFAULT 'complaint_ticket', tenant_id TEXT NOT NULL DEFAULT 'local', import_batch_id TEXT NOT NULL DEFAULT '', ticket_id TEXT)`)
const insertBackup = db.prepare(`INSERT INTO ${BACKUP_TABLE} (id, payload, import_month, data_source_type, tenant_id, import_batch_id, ticket_id) VALUES (?, ?, ?, ?, ?, ?, ?)`)
const backupTx = db.transaction(() => {
  for (const item of affected) {
    insertBackup.run(item.id, JSON.stringify(item.payload), item.payload.importMonth || '', item.payload.dataSourceType || 'complaint_ticket', item.payload.tenantId || 'local', item.payload.importBatchId || '', item.payload.ticketId || null)
  }
})
backupTx()
const backupCount = db.prepare(`SELECT COUNT(*) AS n FROM ${BACKUP_TABLE}`).get().n
console.log(`\n备份表 ${BACKUP_TABLE}: ${backupCount} 行（与受影响数一致性: ${backupCount === affected.length ? '一致' : '不一致！中止'}）`)
if (backupCount !== affected.length) process.exit(1)

// ② 落盘：problemType 改新域 + problemSummary 留痕
const update = db.prepare('UPDATE records SET payload = ? WHERE id = ?')
const now = new Date().toISOString()
let done = 0
const tx = db.transaction(() => {
  for (const item of affected) {
    const p = item.payload
    const trace = `[2026-12-04 配额域定义收紧迁移] problemType 配额与权限申请 → ${item.newDomain}`
    const next = {
      ...p,
      problemType: item.newDomain,
      retagHistory: [...(Array.isArray(p.retagHistory) ? p.retagHistory : []), trace].slice(-20),
      updatedAt: now,
    }
    update.run(JSON.stringify(next), item.id)
    done++
  }
})
tx()
console.log(`迁移完成: ${done}/${affected.length} 条`)
console.log(`回滚方式: sqlite3 server/data/auth.db "INSERT OR REPLACE INTO records SELECT * FROM ${BACKUP_TABLE}"`)
