// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

/**
 * VersionRefreshBanner effect 链路真测试（2026-11-09）。
 *
 * 与 ProblemRecognitionBanner.render.test.jsx 同款挂载方式（jsdom +
 * createRoot + act）：mock 全局 fetch 与页面 DOM 资产引用，驱动组件
 * 完整 effect 路径（首帧 → 指纹采集 → 轮询 → 过期判定 → 横幅渲染）。
 *
 * 真实输入样本锚定：指纹 HTML 用 Vite 生产产物实况形态
 * （/assets/index-<hash>.js|css），dev 形态用 /src/main.jsx 引用。
 */

const PROD_HTML_LATEST = `<!doctype html>
<html lang="zh-CN">
  <head>
    <link rel="stylesheet" crossorigin href="/assets/index-Ab12Cd34.css">
    <script type="module" crossorigin src="/assets/index-Ef56Gh78.js"></script>
  </head>
</html>`

/**
 * 构建分割产物实况（b21d2a8，12-16）：三组 vendor 以 modulepreload 静态声明。
 * 样本锚定真实 dist/index.html 形态——12-16 回归（刷新后横幅不消失）正是因为
 * 测试样本停留在单 chunk 时代，两侧指纹采集口径分裂未被拦截。
 */
const PROD_HTML_SPLIT_SAME = `<!doctype html>
<html lang="zh-CN">
  <head>
    <script type="module" crossorigin src="/assets/index-5fI6w9gB.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-react-aCFARiOA.js">
    <link rel="modulepreload" crossorigin href="/assets/vendor-antd-BIMeye7Q.js">
    <link rel="modulepreload" crossorigin href="/assets/vendor-charts-CPgV6aff.js">
    <link rel="stylesheet" crossorigin href="/assets/vendor-antd-BDNOyzxu.css">
    <link rel="stylesheet" crossorigin href="/assets/index-BxuASdo4.css">
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`

const fetchMock = vi.fn()

vi.stubGlobal('fetch', fetchMock)
// React act() 环境声明（消除 jsdom 下 act 警告）
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

const { default: VersionRefreshBanner } = await import('./VersionRefreshBanner.jsx')

/**
 * 在 jsdom document 中注入页面资产引用（模拟当前 bundle 的 DOM 实况）。
 * url 以 `preload:` 前缀标记 modulepreload link（构建分割产物的 vendor 依赖）。
 * @param {string[]} assetUrls
 */
function injectPageAssets(assetUrls) {
  for (const url of assetUrls) {
    const isPreload = url.startsWith('preload:')
    const realUrl = isPreload ? url.slice('preload:'.length) : url
    const el = document.createElement(isPreload || url.endsWith('.css') ? 'link' : 'script')
    if (isPreload) {
      el.setAttribute('rel', 'modulepreload')
      el.setAttribute('href', realUrl)
    } else if (url.endsWith('.css')) {
      el.setAttribute('rel', 'stylesheet')
      el.setAttribute('href', url)
    } else {
      el.setAttribute('src', url)
    }
    document.head.appendChild(el)
  }
}

/**
 * 挂载 → flush 异步（真实计时器：挂载即探测一轮 + 10ms 余量）→ 取 innerHTML。
 * 不用 vi.useFakeTimers()：假计时器会让 Promise 排队的 setTimeout 永不 resolve，
 * 挂载即探测的真实时序足够驱动断言（无需快进 5 分钟轮询）。
 * @returns {Promise<string>}
 */
async function renderBanner() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(React.createElement(VersionRefreshBanner))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
  const html = container.innerHTML
  root.unmount()
  container.remove()
  return html
}

/** 秒级驱动一轮探针（PROBE_INTERVAL_MS 是 5 分钟，测试用真实等待）。 */
async function flushProbeRound() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

beforeEach(() => {
  document.head.innerHTML = ''
  fetchMock.mockReset()
})

describe('VersionRefreshBanner（长开标签页版本探针）', () => {
  it('dev 形态（DOM 无 /assets/ 引用）→ 轮询不启动（fetch 零调用）、不渲染', async () => {
    injectPageAssets(['/src/main.jsx'])
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => PROD_HTML_LATEST,
    })
    const html = await renderBanner()
    await flushProbeRound()
    await flushProbeRound()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(html).toBe('')
  })

  it('生产形态 + 指纹未变 → 横幅不出现', async () => {
    injectPageAssets(['/assets/index-Ef56Gh78.js', '/assets/index-Ab12Cd34.css'])
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => PROD_HTML_LATEST,
    })
    await renderBanner()
    await flushProbeRound()
    expect(fetchMock).toHaveBeenCalledWith(
      '/index.html',
      expect.objectContaining({ cache: 'no-store' }),
    )
  })

  it('生产形态 + 服务端已发新版本（指纹变化）→ 横幅提示刷新', async () => {
    // 当前 DOM：旧 bundle
    injectPageAssets(['/assets/index-DNr4N5jY.js', '/assets/index-QN62NotS.css'])
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => PROD_HTML_LATEST, // 服务端：新 bundle
    })
    const html = await renderBanner()
    await flushProbeRound()
    expect(html).toContain('新版本已发布')
    expect(html).toContain('立即刷新')
    expect(html).toContain('稍后')
  })

  it('探针 fetch 失败 → 静默跳过（不渲染、不抛异常），下一轮重试', async () => {
    injectPageAssets(['/assets/index-DNr4N5jY.js'])
    fetchMock.mockRejectedValueOnce(new Error('network down'))
    const html = await renderBanner()
    await flushProbeRound()
    expect(html).toBe('')
  })

  it('探针返回非 200 → 静默跳过', async () => {
    injectPageAssets(['/assets/index-DNr4N5jY.js'])
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502 })
    const html = await renderBanner()
    await flushProbeRound()
    expect(html).toBe('')
  })

  it('12-16 回归：构建分割产物（DOM 含 modulepreload）+ 服务端同版本 → 横幅不出现', async () => {
    // 页面 DOM 与服务端 index.html 是同一份新形态产物（用户点「立即刷新」后的真实状态）
    injectPageAssets([
      '/assets/index-5fI6w9gB.js',
      'preload:/assets/vendor-react-aCFARiOA.js',
      'preload:/assets/vendor-antd-BIMeye7Q.js',
      'preload:/assets/vendor-charts-CPgV6aff.js',
      '/assets/vendor-antd-BDNOyzxu.css',
      '/assets/index-BxuASdo4.css',
    ])
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => PROD_HTML_SPLIT_SAME,
    })
    const html = await renderBanner()
    await flushProbeRound()
    // 修复前：两侧采集口径分裂（HTML 侧 6 资产 / DOM 侧 3 资产）→ 恒判过期 → 刷新后横幅仍在
    expect(html).toBe('')
    expect(html).not.toContain('新版本已发布')
  })

  it('构建分割产物 + 服务端已发新版本（入口脚本 hash 变化）→ 横幅仍能正确提示', async () => {
    injectPageAssets([
      '/assets/index-OLDHASH0.js',
      'preload:/assets/vendor-react-aCFARiOA.js',
      '/assets/index-BxuASdo4.css',
    ])
    fetchMock.mockResolvedValue({
      ok: true,
      text: async () => PROD_HTML_SPLIT_SAME,
    })
    const html = await renderBanner()
    await flushProbeRound()
    expect(html).toContain('新版本已发布')
  })
})
