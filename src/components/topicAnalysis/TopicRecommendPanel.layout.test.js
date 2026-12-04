import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('TopicRecommendPanel refresh', () => {
  const source = fs.readFileSync(new URL('./TopicRecommendPanel.jsx', import.meta.url), 'utf8')
  const page = fs.readFileSync(new URL('../../pages/TopicAnalysis.jsx', import.meta.url), 'utf8')

  it('exposes a manual refresh that keeps existing cards on screen', () => {
    expect(source).toContain('刷新推荐')
    expect(source).toContain('onRefresh')
    expect(source).toContain('正在刷新推荐')
    // 12-04 拍板：刷新按钮改「请求服务端重算」（handleServerRegenerate → POST regenerate → 轮询 status），
    // 页面不再前端现算推荐（runRecommend force 真算链路已删）
    expect(page).toContain('handleServerRegenerate')
    expect(page).toContain("onRefresh={() => void handleServerRegenerate()}")
    expect(page).not.toContain('runRecommend({ force: true })')
    expect(page).toContain('loading={recordsLoading && cards.length === 0}')
  })
})
