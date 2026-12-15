import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * 服务端建库产品并集校验（12-14 C5 · 补强⑨ + 规则26）。
 *
 * 判据 = enabled || analysisPostUseRating（与前端 analysisScope.isAnalysisEnabledProduct
 * 同构但服务端内联实现——双向同步纪律）。三消费链：actions POST / patrol PATCH /
 * postUseActions POST。本文件测纯函数三态 + 三链接线形态（路由级 400 行为由各自
 * 路由测试补——patrolQuery.test.js createProductKey 组 + postUseActions.test.js C4 组）。
 */

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fi-product-scope-'))
process.env.AUTH_DATABASE_PATH = path.join(tmpDir, 'test.db')
process.env.SERVER_DATA_DIR = tmpDir
process.env.JWT_SECRET = 'test-jwt-secret-for-product-scope-xx'

describe('productScopeGuard（C5 服务端并集判据）', () => {
  beforeAll(async () => {
    const { closeDb, getDb } = await import('./db.js')
    closeDb()
    getDb()
    const { initBusinessSchema } = await import('./businessDb.js')
    initBusinessSchema()
  })

  afterAll(async () => {
    const { closeDb } = await import('./db.js')
    closeDb()
  })

  it('目录未加载（空）时降级放行——校验依赖目录，缺失不堵业务', async () => {
    const { isProductKeyInAnalysisScope } = await import('./productScopeGuard.js')
    // 未注入 managed 目录 → getCatalogProducts 走 builtin（eip/vpc enabled）
    // 但目录加载失败降级路径的语义是：非 Array/空 → 放行。builtin 有内容时按并集判。
    // 此处验证函数形态：空 key 恒放行（未改选回退宿主产品）
    expect(isProductKeyInAnalysisScope('')).toBe(true)
    expect(isProductKeyInAnalysisScope(null)).toBe(true)
    expect(isProductKeyInAnalysisScope(undefined)).toBe(true)
  })

  it('并集判据：enabled || analysisPostUseRating 双关全关不进、任一开即进', async () => {
    const { storageRepository } = await import('./storageRepository.js')
    storageRepository.putMeta('product_catalog_managed_v1', {
      version: 1, updatedAt: 't', products: [
        { key: 'both_on', name: '双开', enabled: true, analysisPostUseRating: true, specs: [] },
        { key: 'ticket_only', name: '仅工单', enabled: true, analysisPostUseRating: false, specs: [] },
        { key: 'post_use_only', name: '仅用后即评', enabled: false, analysisPostUseRating: true, specs: [] },
        { key: 'both_off', name: '全关', enabled: false, analysisPostUseRating: false, specs: [] },
      ], deletedKeys: [], disabledAnalysisKeys: [],
    })
    const { refreshProductCatalogForWrite, isProductKeyInAnalysisScope, validateProductKeyInAnalysisScope } =
      await import('./productScopeGuard.js')
    await refreshProductCatalogForWrite()
    expect(isProductKeyInAnalysisScope('both_on')).toBe(true)
    expect(isProductKeyInAnalysisScope('ticket_only')).toBe(true)
    expect(isProductKeyInAnalysisScope('post_use_only')).toBe(true)
    expect(isProductKeyInAnalysisScope('both_off')).toBe(false)
    expect(isProductKeyInAnalysisScope('not_in_catalog')).toBe(false)
    const err = validateProductKeyInAnalysisScope('both_off')
    expect(err).toContain('不在分析范围')
    expect(validateProductKeyInAnalysisScope('ticket_only')).toBeNull()
  })

  it('三链接线形态：routes 源码各消费 validateProductKeyInAnalysisScope（防半吊子接线回潮）', () => {
    const root = process.cwd()
    const readAt = (p) => fs.readFileSync(path.join(root, p), 'utf-8')
    // patrolQuery：createProductKey 校验分支
    const patrol = readAt('server/routes/patrolQuery.js')
    expect(patrol).toMatch(/validateProductKeyInAnalysisScope\(createProductKey/)
    // postUseActions：newAction.productKey 校验分支
    const postUse = readAt('server/routes/postUseActions.js')
    expect(postUse).toMatch(/String\(body\.newAction\.productKey\)/)
    // actions：POST productKey 校验分支
    const actions = readAt('server/routes/actions.js')
    expect(actions).toMatch(/validateProductKeyInAnalysisScope\(String\(body\.productKey\)/)
  })
})
