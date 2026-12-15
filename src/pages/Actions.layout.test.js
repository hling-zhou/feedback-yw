import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Actions page tabs', () => {
  const source = fs.readFileSync(new URL('./Actions.jsx', import.meta.url), 'utf8')

  it('keeps meeting todos first, then product actions and problem reduction; post-use JIRA tab removed', () => {
    expect(source).toContain("label: '会议待办'")
    expect(source).toContain("label: '产品举措与进展'")
    expect(source).toContain("label: '问题压降'")
    expect(source).toContain("label: 'Playbook 沉淀'")
    // 用后即评JIRA tab 已下线：编辑功能收进反馈库 · 用后即评满意度 · 产品部溯源视图
    expect(source).not.toContain("label: '用后即评JIRA'")
    expect(source).not.toContain('<PostUseJiraTab />')
    expect(source).not.toContain("rawTab === 'product' || rawTab === 'post-use-jira'")
    // 旧链接 tab=post-use-jira 自动重定向
    expect(source).toContain("rawTab === 'post-use-jira'")
    expect(source).toContain("navigate('/feedbacks?lane=post_use&view=trace', { replace: true })")
    expect(source).toContain('<TicketTodoTab />')
    expect(source).toContain('<ProductActionsTab />')
    expect(source).toContain('<ProblemReductionTab />')
    expect(source).toContain('<PlaybookPromotionPanel />')
    expect(source).not.toContain('title="产品举措与进展"')
    expect(source).toContain('[&_.ant-tabs-tab]:text-[14px]')
    expect(source).toContain('[&_.ant-tabs-tab]:font-bold')
    expect(source.indexOf("label: '会议待办'")).toBeLessThan(
      source.indexOf("label: '产品举措与进展'"),
    )
    expect(source.indexOf("label: '产品举措与进展'")).toBeLessThan(
      source.indexOf("label: '问题压降'"),
    )
    expect(source.indexOf("label: '问题压降'")).toBeLessThan(
      source.indexOf("label: 'Playbook 沉淀'"),
    )
  })

  it('slims the action list: removes 问题类型/用户旅程/来源/举措详情 columns and merges 最近更新', () => {
    // 删除的列
    expect(source).not.toContain("title: '问题类型'")
    expect(source).not.toContain("title: '用户旅程'")
    expect(source).not.toContain("title: '来源'")
    expect(source).not.toContain("title: '举措详情'")
    // 合并的列：原"最近更新时间"/"最近更新人员" → 单列"最近更新"
    expect(source).not.toContain("title: '最近更新时间'")
    expect(source).not.toContain("title: '最近更新人员'")
    expect(source).toContain("title: '最近更新'")
    // 保留的核心列（12-14 更名：产品名称 → 产品（落地对象），影响产品列上线的伴生调整）
    expect(source).toContain("title: '产品（落地对象）'")
    expect(source).not.toContain("title: '产品名称'")
    expect(source).toContain("title: '问题'")
    expect(source).toContain("title: '举措'")
    expect(source).toContain("title: '状态'")
    // 12-14 需求2：影响产品列插在「举措」与「关联反馈」之间（列序断言防错位回潮）
    expect(source).toContain('title="影响产品"')
    const actionColIdx = source.indexOf("title: '举措'")
    const impactedColIdx = source.indexOf('title="影响产品"')
    const linkedColIdx = source.indexOf('title="关联反馈"')
    expect(impactedColIdx).toBeGreaterThan(actionColIdx)
    expect(impactedColIdx).toBeLessThan(linkedColIdx)
    // 影响产品 cell 必须走 resolveLinkedTicketIds 同 resolver（修正①：与关联反馈列周期口径同源）
    expect(source).toContain('linkedTicketIds={resolveLinkedTicketIds(record)}')
  })
})

describe('ProblemReductionTab height', () => {
  const source = fs.readFileSync(new URL('./ProblemReductionTab.jsx', import.meta.url), 'utf8')

  it('fills remaining viewport after chrome instead of a short magic grid', () => {
    expect(source).toContain('lg:h-[calc(100dvh-9.5rem)]')
    expect(source).toContain('min-h-0 flex-1')
    expect(source).not.toContain('h-[calc(100dvh-13.5rem)]')
  })
})

describe('工单详情抽屉叠加语义守卫（2026-11-04 关闭详情后举措抽屉消失教训）', () => {
  const source = fs.readFileSync(new URL('./Actions.jsx', import.meta.url), 'utf8')

  /** 提取 openFeedbackByTicketId 函数体（从声明到依赖数组收尾） */
  function extractOpenFeedbackByTicketId(src) {
    const start = src.indexOf('const openFeedbackByTicketId = useCallback(')
    if (start < 0) return null
    const endMarker = 'setSelectedDirect],'
    const end = src.indexOf(endMarker, start)
    if (end < 0) return null
    return src.slice(start, end + endMarker.length)
  }

  it('举措抽屉内点工单不得关闭举措抽屉（替换语义回潮即红）', () => {
    const body = extractOpenFeedbackByTicketId(source)
    expect(body).toBeTruthy()
    // 旧 bug 形态：setEditOpen(false) + setEditing(null) 关掉自身 → 工单详情关回后举措抽屉消失
    expect(body).not.toContain('setEditOpen(false)')
    expect(body).not.toContain('setEditing(null)')
    // 叠加语义必须保留：打开工单详情
    expect(body).toContain('setSelectedDirect(record)')
  })
})

describe('关联反馈表头 hint 口径（12-14 E6：巡检档不挂工单语义）', () => {
  const source = fs.readFileSync(new URL('./Actions.jsx', import.meta.url), 'utf8')

  it('api_patrol 档 hint 为「来源失败组见举措详情抽屉」，旧 RequestID 回填话术不得回潮', () => {
    expect(source).toContain("api_patrol: '巡检举措不挂工单；来源失败组见举措详情抽屉。'")
    // 旧话术把「关联反馈」误导成 RequestID 回填，与 E4 抽屉分区（来源失败组）口径冲突
    expect(source).not.toContain('按失败组回填关联的请求标识')
    expect(source).not.toContain('关联的失败请求 RequestID')
  })
})

describe('复合筛选影响产品接线（12-15 需求6：改名 + 新增筛选）', () => {
  const source = fs.readFileSync(new URL('./Actions.jsx', import.meta.url), 'utf8')
  const filterModelSource = fs.readFileSync(
    new URL('../lib/actionItemFilterModel.js', import.meta.url),
    'utf8',
  )
  const compositeFilterSource = fs.readFileSync(
    new URL('../components/actions/ActionItemCompositeFilter.jsx', import.meta.url),
    'utf8',
  )

  it('「产品」筛选 label 改名「产品（落地对象）」，旧裸「产品」label 禁回潮', () => {
    expect(filterModelSource).toContain("productKeys: '产品（落地对象）'")
    expect(filterModelSource).toContain("impactedProductName: '影响产品'")
    // 旧 label 回潮即红：裸「产品」与落地对象/影响产品口径混淆
    expect(filterModelSource).not.toContain("productKeys: '产品'")
    // 归组口径：影响产品属「关联」组（关联反馈的属性），落地对象属「举措」组
    expect(filterModelSource).toContain("keys: ['ticketId', 'impactedProductName']")
  })

  it('影响产品选项 = stats 出口范围实存（loadStats 消费 → options 透传）', () => {
    // loadStats 消费 impactedProductNames 建 options
    expect(source).toContain('setImpactedProductOptions(')
    expect(source).toContain('data.impactedProductNames')
    // 复合筛选组件透传
    expect(source).toContain('impactedProductOptions,')
    // 空态占位文案同步新口径
    expect(compositeFilterSource).toContain(
      '选择属性筛选（产品（落地对象）、影响产品、状态、关联工单…）',
    )
    expect(compositeFilterSource).not.toContain('选择属性筛选（产品、状态、关联工单…）')
  })

  it('切档清空复合筛选（12-15 拍板），周期筛选/时间范围保留', () => {
    // Segmented onChange 内必须有 setFilters(clearAllActionItemFilters())
    const segmentedStart = source.indexOf('<Segmented')
    expect(segmentedStart).toBeGreaterThanOrEqual(0)
    const segmentedEnd = source.indexOf('options={ACTION_SOURCE_SEGMENTS}', segmentedStart)
    expect(segmentedEnd).toBeGreaterThan(segmentedStart)
    const segmentedBlock = source.slice(segmentedStart, segmentedEnd)
    expect(segmentedBlock).toContain('setFilters(clearAllActionItemFilters())')
  })
})
