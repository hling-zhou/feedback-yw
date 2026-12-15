import { describe, expect, it, vi, beforeEach } from 'vitest'

/**
 * 修正②（12-14 需求2）：listPostUseActionSources actionId 级模块缓存——
 * 同一举措的「关联反馈」cell 与「影响产品」cell 共享一次 fetch。
 * 必须先 mock apiClient 再动态 import 被测模块（缓存 Map 是模块级状态，静态 import 会拿到真实 fetch 绑定）。
 */

const apiFetchMock = vi.fn()

vi.mock('./apiClient.js', () => ({
  apiFetch: (...args) => apiFetchMock(...args),
}))

const { listPostUseActionSources, resetPostUseActionSourcesCache } = await import('./postUseActionClient.js')

function primeResponse(actionId) {
  apiFetchMock.mockResolvedValueOnce({
    traces: [{ id: 't1', product: '云专线' }],
    visits: [{ id: 'v1', productName: '弹性公网IP' }],
    _actionId: actionId,
  })
}

describe('listPostUseActionSources actionId 级缓存（修正②）', () => {
  beforeEach(() => {
    apiFetchMock.mockReset()
    resetPostUseActionSourcesCache()
  })

  it('同 actionId 两次调用仅一次 fetch（并发去重：in-flight Promise 共享）', async () => {
    primeResponse('a1')
    const first = listPostUseActionSources('a1')
    const second = listPostUseActionSources('a1')
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    const [r1, r2] = await Promise.all([first, second])
    expect(r1.traces).toHaveLength(1)
    expect(r2.visits).toHaveLength(1)
    // 落缓存后第三次调用不再 fetch
    const third = await listPostUseActionSources('a1')
    expect(apiFetchMock).toHaveBeenCalledTimes(1)
    expect(third.traces).toHaveLength(1)
  })

  it('不同 actionId 各自 fetch，不串缓存', async () => {
    primeResponse('a1')
    primeResponse('a2')
    await Promise.all([listPostUseActionSources('a1'), listPostUseActionSources('a2')])
    expect(apiFetchMock).toHaveBeenCalledTimes(2)
  })

  it('失败不进缓存：下次调用可重试（不被错误 Promise 钉死）', async () => {
    apiFetchMock.mockRejectedValueOnce(new Error('网络失败'))
    await expect(listPostUseActionSources('a9')).rejects.toThrow('网络失败')
    primeResponse('a9')
    const retried = await listPostUseActionSources('a9')
    expect(apiFetchMock).toHaveBeenCalledTimes(2)
    expect(retried.traces).toHaveLength(1)
  })

  it('空 actionId 归一为空结果，不发请求', async () => {
    const res = await listPostUseActionSources('   ')
    expect(res).toEqual({ traces: [], visits: [] })
    expect(apiFetchMock).not.toHaveBeenCalled()
  })
})
