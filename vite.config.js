import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const rootDir = path.dirname(fileURLToPath(import.meta.url))
const ooxmlWebcryptoFallback = path.join(rootDir, 'src/lib/ooxmlWebcrypto.js')
// E2E 等场景可把 /api 代理指向非默认端口（如 3101），dev 默认仍是 3001
const apiProxyTarget = process.env.VITE_PROXY_TARGET || 'http://127.0.0.1:3001'

/** 包内是相对路径 import，alias 匹配不到；按解析后的绝对路径替换。 */
function ooxmlWebcryptoFallbackPlugin() {
  return {
    name: 'ooxml-webcrypto-fallback',
    enforce: 'pre',
    resolveId(id, importer) {
      if (!importer || !id.includes('webcrypto')) return null
      const resolved = path.resolve(path.dirname(importer), id).replace(/\\/g, '/')
      if (resolved.endsWith('ooxml-encryption/dist/crypto/webcrypto.js')) {
        return ooxmlWebcryptoFallback
      }
      return null
    },
  }
}

export default defineConfig({
  plugins: [ooxmlWebcryptoFallbackPlugin(), react()],
  // Node 内置模块不被打包到浏览器 bundle（快照重建在服务端运行，前端只调 API）
  build: {
    rollupOptions: {
      external: ['crypto', 'module', 'fs', 'path', 'os', 'child_process', 'better-sqlite3'],
      output: {
        // 三组 vendor 分割（12-15 拍板）：单 4.8MB chunk → 依赖指纹化分组，业务发布不重下依赖。
        // 分组依据 = sourcemap 实测模块分布（antd 系 ~1000 / 图表系 ~140+lodash191 / react 生态）。
        // 故意不设兜底全量认领：ooxml-encryption/@noble 是 parseFile.js 动态 import 懒加载链，
        // 认领会把它们并进 eager chunk 造成首屏回退；未匹配的小包（papaparse/xlsx/jszip 等）留 index。
        manualChunks(id) {
          if (!id.includes('/node_modules/')) return undefined
          const pkg = id.slice(id.indexOf('/node_modules/') + '/node_modules/'.length)
          if (/^(antd\/|@ant-design\/|@rc-component\/|dayjs\/|@babel\/runtime|stylis|@emotion\/)/.test(pkg)) {
            return 'vendor-antd'
          }
          if (/^(recharts|recharts-scale|d3-|lodash\/|react-smooth|decimal\.js-light|fast-equals|eventemitter3|internmap|tiny-invariant|prop-types)/.test(pkg)) {
            return 'vendor-charts'
          }
          if (/^(react\/|react-dom\/|react-router|scheduler\/|react-is)/.test(pkg)) {
            return 'vendor-react'
          }
          return undefined
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5175,
    strictPort: false,
    proxy: {
      '/api': { target: apiProxyTarget, changeOrigin: true },
    },
  },
  preview: {
    host: '127.0.0.1',
  },
  test: {
    environment: 'node',
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**'],
    server: {
      deps: {
        inline: ['ooxml-encryption'],
      },
    },
  },
})
