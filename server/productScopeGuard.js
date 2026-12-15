/**
 * 服务端建库产品并集校验（12-14 C5 · 补强⑨ + 规则26）。
 *
 * 判据与前端 analysisScope.isAnalysisEnabledProduct 同构（enabled || analysisPostUseRating），
 * 但按「服务端内联不 import 前端链」纪律在服务端独立实现三行——两条链路判据演进时
 * 需双向同步（守卫：productScopeGuard.test.js 对拍 meta 目录）。
 *
 * 三条消费链：
 * - C2 A/B 宿主：routes/actions.js POST /api/actions（productKey 进 body 时校验）；
 * - C3 巡检宿主：routes/patrolQuery.js PATCH（createProductKey 校验）；
 * - C4 用后即评宿主：routes/postUseActions.js POST（newAction.productKey 校验）。
 *
 * 目录刷新先例（actions.js refreshProductCatalogForProblemView）：刷新失败降级用缓存，
 * 不阻塞业务写路径。
 */
import { getCatalogProducts } from '../src/lib/productCatalogLoader.js'
import { loadManagedProductCatalog } from '../src/storage/productCatalogStore.js'
import { storageRepository } from './storageRepository.js'

/** @param {import('fastify').FastifyBaseLogger} [logger] */
export async function refreshProductCatalogForWrite(logger) {
  const adapter = {
    getMeta: (key) => storageRepository.getMeta(key),
    putMeta: (key, value) => storageRepository.putMeta(key, value),
  }
  try {
    await loadManagedProductCatalog(adapter)
  } catch (err) {
    logger?.warn?.(
      `[productScope] 产品目录刷新失败，降级用缓存: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

/**
 * 建库归属产品是否在分析范围并集内（enabled || analysisPostUseRating）。
 * 目录未加载/为空时放行（降级不阻塞——校验依赖目录，目录缺失时不能把业务全堵死）。
 * @param {string | undefined | null} productKey
 * @returns {boolean}
 */
export function isProductKeyInAnalysisScope(productKey) {
  const key = String(productKey ?? '').trim()
  if (!key) return true // 空 = 未改选，不校验（回退宿主产品）
  const products = getCatalogProducts()
  if (!Array.isArray(products) || !products.length) return true // 目录缺失降级放行
  return products.some(
    (p) => p && p.key === key && Boolean(p.enabled || p.analysisPostUseRating),
  )
}

/**
 * 校验并返回错误消息（null = 通过）。
 * @param {string | undefined | null} productKey
 * @param {string} [fieldLabel] - 报错字段名（如「归属产品」）
 * @returns {string | null}
 */
export function validateProductKeyInAnalysisScope(productKey, fieldLabel = '归属产品') {
  if (isProductKeyInAnalysisScope(productKey)) return null
  return `所选${fieldLabel}不在分析范围内（至少参与一项分析的产品才能挂举措）`
}
