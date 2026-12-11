import fs from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * records 表索引迁移守卫（12-11 深分页性能修复 + 重复索引清理）。
 *
 * 拍板口径（docs/conventions/README.md 守卫索引登记）：
 *   ① 复合索引 idx_records_source_month(data_source_type, import_month DESC, id ASC)
 *      必须由 initBusinessSchema 建立——单类型分页查询（dataSourceType IN +
 *      import_month 范围 + ORDER BY import_month DESC, id ASC）免 TEMP B-TREE
 *      全窗排序（深分页 2.7s/页 → 70~86ms/页的收益主体）；
 *   ② partial 唯一索引 idx_records_tenant_src_ticket（灌库脚本残留，与
 *      idx_records_ticket_unique 同列重复）必须被清理——写路径每条白维护两份；
 *   ③ 顺序硬约束（12-07 先例）：索引含补列（data_source_type/import_month），
 *      必须在 migrateRecordsIndexColumns 补列之后创建——新库启动即炸的形态
 *      由本守卫新库从零初始化路径天然覆盖。
 *
 * 真实链路：真 DB（隔离临时库）+ initBusinessSchema 完整初始化（含全部既有
 * 迁移顺序），不 fixture 造索引——锚定在链路层。
 */
process.env.AUTH_DATABASE_PATH = `/tmp/fi-records-index-guard-${process.pid}.db`
fs.rmSync(process.env.AUTH_DATABASE_PATH, { force: true })

const { getDb, closeDb } = await import('./db.js')

beforeAll(() => {
  // 触发完整 initBusinessSchema（getDb 首次调用链）
  getDb()
})

afterAll(() => {
  closeDb()
  fs.rmSync(process.env.AUTH_DATABASE_PATH, { force: true })
})

function recordIndexes() {
  return getDb()
    .prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='records' AND name NOT LIKE 'sqlite_%'")
    .all()
}

describe('records 索引迁移守卫', () => {
  it('新库从零初始化：复合索引 idx_records_source_month 存在且列序正确（类型→月份 DESC→id ASC）', () => {
    const idx = recordIndexes().find((r) => r.name === 'idx_records_source_month')
    expect(idx).toBeTruthy()
    // 列序 + 方向断言（防后续手滑改成 ASC 或列换位）
    expect(idx.sql).toContain('data_source_type, import_month DESC, id ASC')
  })

  it('partial 重复索引 idx_records_tenant_src_ticket 被清理（新库不存在）', () => {
    const names = recordIndexes().map((r) => r.name)
    expect(names).not.toContain('idx_records_tenant_src_ticket')
  })

  it('存量库残留清理：库中已有 partial 索引时，initBusinessSchema 再次运行会删掉它（模拟生产 auth.db 残留形态）', () => {
    // 生产 auth.db 的 partial 索引来自灌库脚本残留——新库用例覆盖不到这条路径，
    // 用「手工建 partial → closeDb → 重新 getDb（initBusinessSchema 幂等重跑）」
    // 模拟存量库启动迁移。
    const db = getDb()
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_records_tenant_src_ticket
       ON records(tenant_id, data_source_type, ticket_id)
       WHERE ticket_id IS NOT NULL`,
    )
    const namesBefore = recordIndexes().map((r) => r.name)
    expect(namesBefore).toContain('idx_records_tenant_src_ticket')
    closeDb()
    getDb() // 重跑 initBusinessSchema（全部 CREATE/DROP IF NOT EXISTS/EXISTS 幂等）
    const namesAfter = recordIndexes().map((r) => r.name)
    expect(namesAfter).not.toContain('idx_records_tenant_src_ticket')
    expect(namesAfter).toContain('idx_records_ticket_unique')
  })

  it('full 唯一索引 idx_records_ticket_unique 保留（工单号去重约束存活）', () => {
    const idx = recordIndexes().find((r) => r.name === 'idx_records_ticket_unique')
    expect(idx).toBeTruthy()
    expect(idx.sql).toContain('tenant_id, data_source_type, ticket_id')
  })

  it('唯一约束语义存活：重复 (tenant, source, ticket_id) 插入被拒，多行 NULL 不冲突', () => {
    const db = getDb()
    const insert = db.prepare(
      `INSERT INTO records (id, payload, import_month, data_source_type, tenant_id, import_batch_id, ticket_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    const base = ['2026-12', 'complaint_ticket', 'guard-tenant', '', 'TK-GUARD-1']
    insert.run('idx-guard-a', JSON.stringify({ id: 'idx-guard-a' }), ...base)
    // 同键第二条 → SQLITE_CONSTRAINT_UNIQUE（isTicketUniqueViolation 同款判定）
    expect(() =>
      insert.run('idx-guard-b', JSON.stringify({ id: 'idx-guard-b' }), ...base),
    ).toThrowError(/UNIQUE/)
    // ticket_id NULL 多行互不冲突（partial→full 等价性的行为面证明）
    insert.run('idx-guard-null-1', JSON.stringify({ id: 'idx-guard-null-1' }), '2026-12', 'complaint_ticket', 'guard-tenant', '', null)
    expect(() =>
      insert.run('idx-guard-null-2', JSON.stringify({ id: 'idx-guard-null-2' }), '2026-12', 'complaint_ticket', 'guard-tenant', '', null),
    ).not.toThrow()
    // 清理本用例数据（构造型用例身份独立，不残留给后续会话）
    db.prepare(`DELETE FROM records WHERE tenant_id = 'guard-tenant'`).run()
  })

  it('单类型分页查询计划免 TEMP B-TREE 排序（走复合索引）', () => {
    const db = getDb()
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT payload FROM records
         WHERE import_month >= '2026-12' AND import_month <= '2026-12'
           AND data_source_type IN ('post_use_rating')
         ORDER BY import_month DESC, id ASC LIMIT 1000 OFFSET 12000`,
      )
      .all()
    const detail = plan.map((p) => p.detail).join(' | ')
    expect(detail).toContain('idx_records_source_month')
    expect(detail).not.toContain('TEMP B-TREE FOR ORDER BY')
    // 唯一索引仍可被点查询使用（未误删证据）
    const plan2 = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT id FROM records
         WHERE tenant_id = ? AND data_source_type = ? AND ticket_id = ?`,
      )
      .all('guard-tenant', 'complaint_ticket', 'TK-GUARD-X')
    const detail2 = plan2.map((p) => p.detail).join(' | ')
    expect(detail2).toContain('idx_records_ticket_unique')
  })
})
