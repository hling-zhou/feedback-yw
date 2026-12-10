/**
 * 一次性迁移脚本：留观升级举措补问题列（2026-12-10）
 *
 * 背景：promote 路由旧版把留观问题标题写进举措列（content）、问题列恒空。
 * 改版后映射为 painPointSnapshot = issue.title、content 由表单填写。
 * 本脚本把存量 source='observation' 且问题列为空的举措补齐问题列：
 *   painPointSnapshot ← content（举措列保留原文不动，后续可在 UI 编辑或回退重建）。
 *
 * 幂等：问题列非空的举措自动跳过；--dry-run 只扫描不写入。
 * 不动：status / scheduleAt / promotedTo / content。
 *
 * 用法：
 *   node scripts/migrate-observation-promote-fields.mjs [--dry-run]
 *   FEEDBACK_DB=/path/to/auth.db node scripts/migrate-observation-promote-fields.mjs
 *
 * 正式执行只在存在实际变更时备份 DB，且不覆盖已有备份；变更单事务，任一失败整体回滚。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyFileSync, existsSync } from 'node:fs'
import Database from 'better-sqlite3'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DB_PATH = process.env.FEEDBACK_DB || path.resolve(__dirname, '../server/data/auth.db')

const dryRun = process.argv.includes('--dry-run')

function main() {
  const db = new Database(DB_PATH)
  try {
    console.log(`数据库: ${DB_PATH}`)
    if (dryRun) console.log('[DRY RUN] 只扫描不写入\n')

    const rows = db
      .prepare(`SELECT id, source, payload FROM action_items WHERE source = 'observation'`)
      .all()
    /** @type {Array<{ id: string; payload: string; title: string }>} */
    const planned = []
    /** @type {Array<{ id: string; reason: string }>} */
    const skipped = []

    for (const row of rows) {
      /** @type {Record<string, unknown>} */
      let payload
      try {
        payload = JSON.parse(row.payload)
      } catch {
        skipped.push({ id: row.id, reason: 'payload 非法 JSON' })
        continue
      }
      const existing = String(payload.painPointSnapshot ?? '').trim()
      if (existing) {
        skipped.push({ id: row.id, reason: `问题列已有值（${existing.slice(0, 30)}…），跳过` })
        continue
      }
      const content = String(payload.content ?? '').trim()
      if (!content) {
        skipped.push({ id: row.id, reason: 'content 为空，无可迁移标题' })
        continue
      }
      planned.push({ id: row.id, payload: row.payload, title: content })
    }

    console.log(`source='observation' 举措共 ${rows.length} 条：拟补 ${planned.length} 条，跳过 ${skipped.length} 条`)
    for (const p of planned) console.log(`  ${p.id} painPointSnapshot ← "${p.title.slice(0, 50)}${p.title.length > 50 ? '…' : ''}"`)
    for (const s of skipped) console.log(`  ${s.id} 跳过：${s.reason}`)

    if (dryRun) {
      console.log('\n[DRY RUN] 以上为将要执行的变更，未写入。确认无误后去掉 --dry-run 执行。')
      return
    }
    if (!planned.length) {
      console.log('\n无可变更条目（已迁移完成），数据库未改动。')
      return
    }

    // ---- 备份（存在实际变更才备份；不覆盖已有备份，保留最早迁移前状态供回滚）----
    const backupPath = `${DB_PATH}.pre-observation-promote-fields.bak`
    if (existsSync(backupPath)) {
      console.log(`\n备份已存在、不覆盖: ${backupPath}`)
    } else {
      copyFileSync(DB_PATH, backupPath)
      console.log(`\n已备份: ${backupPath}`)
    }

    // ---- 执行（单事务，任一失败整体回滚）----
    const writeStmt = db.prepare(`UPDATE action_items SET payload = ? WHERE id = ?`)
    const tx = db.transaction(() => {
      for (const p of planned) {
        /** @type {Record<string, unknown>} */
        const payload = JSON.parse(p.payload)
        payload.painPointSnapshot = p.title
        const result = writeStmt.run(JSON.stringify(payload), p.id)
        if (!result.changes) throw new Error(`更新失败（changes=0）: ${p.id}`)
      }
    })
    tx()

    console.log(`\n迁移完成：${planned.length} 条留观升级举措已补齐问题列。`)
  } finally {
    db.close()
  }
}

main()
