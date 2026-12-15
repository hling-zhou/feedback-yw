import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * 11-27 需求守卫：举措详情抽屉必须消费用后即评关联链
 * （/api/post-use-actions/linked/:actionId）——列表「关联反馈」单元格
 * （PostUseLinkedFeedbackCell）有数量而抽屉恒空的断裂回潮即红。
 */
describe('ActionItemDrawer post-use linked sources wiring', () => {
  const source = fs.readFileSync(new URL('./ActionItemDrawer.jsx', import.meta.url), 'utf8')

  it('fetches post-use linked sources and passes them to the list component', () => {
    // 取数上提：抽屉单次 fetch 同源接口
    expect(source).toContain('listPostUseActionSources(item.id)')
    // 纯展示组件接收 traces/visits props（数据由宿主传入，不自取数）
    expect(source).toMatch(/<PostUseLinkedSourceList\s+traces=\{postUseSources\.traces\}\s+visits=\{postUseSources\.visits\}/)
  })

  it('title count is same-source with the list cell (traces + visits alongside ticket count)', () => {
    // 数量同源：用后即评举措标题并列展示溯源/回访数与工单数，不再单报工单数
    expect(source).toContain('溯源/回访 ${postUseLinkedCount}')
    expect(source).toContain('linkedTicketCount')
  })

  it('renders the section only for post_use source actions', () => {
    expect(source).toContain("item.source === 'post_use' ? (")
  })

  it('patrol source actions render linked failure groups section (12-15 E4 · 需求5)', () => {
    // 取数上提：抽屉单次 fetch by-action 反查接口（patrolClient 单源）
    expect(source).toContain('listFailureGroupsByActionId(item.id)')
    // 纯展示组件接收 groups + 跳转回调（E5 groupId 参数）
    expect(source).toMatch(/<PatrolLinkedFailureGroups\s+groups=\{patrolFailureGroups\}/)
    expect(source).toContain('/api-patrol/failures?groupId=')
    // 分支守卫：只对 api_patrol 来源渲染（含 fetch 的 source 守卫 + 渲染分支）
    expect(source).toContain("item?.source !== 'api_patrol'")
    expect(source).toContain("item.source === 'api_patrol' ? (")
    // 标题数量同源：巡检举措「关联反馈」报失败组数（与 E6 hint 口径一致）
    expect(source).toContain('关联反馈（来源失败组 ${patrolFailureGroups.length}）')
  })

  it('builds post-use problem scope from the fetched sources and feeds both section 3 and 5 (11-27 聚合面)', () => {
    // 防回潮守卫：数据 fetch 了但没接进聚合面（本次要修的形态）——分区3 face 与分区5 面板都必须消费 postUseScope
    expect(source).toContain('buildPostUseActionProblemScope(item, postUseSources)')
    expect(source).toMatch(/<PostUseProblemFaces\s+problems=\{postUseScope\.problems\}/)
    expect(source).toContain('scope={postUseScope}')
    // 分区5 参数化（拍板）：条 / 反馈条数 / 无负向线 / post_use 空态文案
    expect(source).toContain('unitLabel="条"')
    expect(source).toContain('areaName="反馈条数"')
    expect(source).toContain('showNegative={false}')
    expect(source).toContain('暂无关联溯源/回访，无法做效果验证')
  })
})
