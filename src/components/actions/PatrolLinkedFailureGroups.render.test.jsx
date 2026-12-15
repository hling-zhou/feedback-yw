import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

/**
 * PatrolLinkedFailureGroups 纯展示组件渲染测试（12-15 E4 · 需求5）。
 * 真渲染（renderToStaticMarkup）验证：巡检来源分区渲染、字段展示形态、
 * 空态文案；ActionItemDrawer 宿主接线（source 分支）由源码断言覆盖
 * （ActionItemDrawer 自身渲染依赖 antd Drawer portal，宿主级真机验收）。
 */
import PatrolLinkedFailureGroups from './PatrolLinkedFailureGroups.jsx'

const sampleGroups = [
  {
    id: 101,
    groupDate: '2026-08-20',
    poolName: '华南-广州3',
    apiPath: '/acl/v3/floatingip/bind',
    userName: 'customer-A',
    productKey: 'eip',
    productName: '弹性公网IP',
    firstRequestId: 'req-e4-001',
    rootCauseL1: '业务冲突',
    rootCauseL2: '绑定关系未解除',
    productActionStatus: '已处理',
    actionSchedule: '',
  },
  {
    id: 102,
    groupDate: '2026-08-21',
    poolName: '华北-北京3',
    apiPath: '/vpc/peering/create',
    userName: 'customer-B',
    productKey: 'vpc',
    productName: '虚拟私有云',
    firstRequestId: 'req-e4-002',
    rootCauseL1Manual: '人工修正根因',
    productActionStatus: 'pending_diagnosis',
  },
]

describe('PatrolLinkedFailureGroups 渲染（12-15 E4）', () => {
  it('渲染失败组条目：日期/池/接口/RequestID/状态 Tag/根因（manual 优先）', () => {
    const html = renderToStaticMarkup(
      <PatrolLinkedFailureGroups groups={sampleGroups} />,
    )
    expect(html).toContain('共 2 个失败组指本举措')
    // 日期/池/接口/客户
    expect(html).toContain('2026-08-20')
    expect(html).toContain('华南-广州3')
    expect(html).toContain('/acl/v3/floatingip/bind')
    expect(html).toContain('customer-A')
    // RequestID 展示（可复制交互真机验收）
    expect(html).toContain('req-e4-001')
    // 状态 Tag：已处理（原值）+ 未诊断（pending_diagnosis 映射）
    expect(html).toContain('已处理')
    expect(html).toContain('未诊断')
    // 根因：L1·L2 拼接 + manual 优先口径
    expect(html).toContain('业务冲突 · 绑定关系未解除')
    expect(html).toContain('人工修正根因')
  })

  it('空数组渲染空态文案（抽屉分区空态 = 无关联）', () => {
    const html = renderToStaticMarkup(<PatrolLinkedFailureGroups groups={[]} />)
    expect(html).toContain('暂无关联失败组')
  })

  it('字段缺失如实显示 —，不造占位文案', () => {
    const html = renderToStaticMarkup(
      <PatrolLinkedFailureGroups
        groups={[{ id: 103, productActionStatus: '', firstRequestId: '' }]}
      />,
    )
    expect(html).toContain('—') // 日期缺省占位
    expect(html).not.toContain('未标注')
    expect(html).not.toContain('req-')
  })

  it('传 onOpenGroup 时渲染跳转按钮（查看失败组）', () => {
    const html = renderToStaticMarkup(
      <PatrolLinkedFailureGroups groups={sampleGroups} onOpenGroup={() => {}} />,
    )
    expect(html).toContain('查看失败组')
    expect(html).toContain('cursor:pointer')
  })

  it('不传 onOpenGroup 时无跳转按钮（纯展示态）', () => {
    const html = renderToStaticMarkup(<PatrolLinkedFailureGroups groups={sampleGroups} />)
    expect(html).not.toContain('查看失败组')
  })
})
