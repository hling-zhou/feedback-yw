import { useMemo, useState } from 'react'
import { Alert, Collapse, Table, Tag, Typography } from 'antd'

const { Text } = Typography

/**
 * 发送提醒邮件 · 预览结果纯展示组件（ReminderSendModal 抽出，供真渲染测试）。
 *
 * 三层信息架构（12-03 拍板）：
 *  1. 统计卡：涵盖产品 / 待办总数 / 收件人数
 *  2. 负责人配置警示行：有待办但未配置负责人的产品（收件人计算只遍历
 *     OWNER_ROLES 配置项，未配置 = 该产品待办无人定向接收）
 *  3. 产品表：新增「负责人」列（未配置红标 + 行红底）；底部类别汇总行
 *  4. 收件人分组明细：默认收起（12-03 用户拍板），展开见按产品分组邮箱
 *
 * 「已配置」判定 = ownerEmails 非空（引擎同源派生，与实际收件人计算共用
 * 同一解析链路——预览展示的口径即发送时真实收件口径，禁前端另写 owners 判定）。
 *
 * @param {object} props
 * @param {{
 *   products: Array<{
 *     productKey: string, productName: string, total: number,
 *     distribution: Record<string, number>, attentionRoles: string[],
 *     owners: Record<string, unknown>, ownerEmails?: string[],
 *   }>,
 *   recipientEmails: string[], recipientCount: number,
 *   totalCount: number, periodLabel: string,
 * }} props.preview
 */
export default function ReminderPreviewResult({ preview }) {
  const [recipientsOpen, setRecipientsOpen] = useState(false)

  const ownerlessProducts = useMemo(
    () => (preview?.products ?? []).filter((p) => !(p.ownerEmails?.length)),
    [preview],
  )

  const categoryTotals = useMemo(() => {
    const keys = [
      ['complaintTickets', '投诉'],
      ['consultationTotal', '咨询'],
      ['internalTraces', '溯源'],
      ['visitEvaluations', '回访'],
      ['pendingActions', '举措'],
      ['openTodos', '待办'],
      ['discussionPending', '待讨论'],
    ]
    const totals = keys.map(([key, label]) => ({
      label,
      value: (preview?.products ?? []).reduce((sum, p) => sum + (p.distribution?.[key] || 0), 0),
    }))
    return totals
  }, [preview])

  const productColumns = [
    {
      title: '产品',
      dataIndex: 'productName',
      key: 'productName',
      width: 110,
      render: (name) => <Text strong style={{ color: '#1890ff' }}>{name}</Text>,
    },
    { title: '待办总数', dataIndex: 'total', key: 'total', width: 70, render: (v) => <Text strong style={{ color: '#cf1322' }}>{v}</Text> },
    {
      title: '各类分布',
      key: 'distribution',
      render: (_, record) => {
        const d = record.distribution
        const parts = []
        if (d.complaintTickets) parts.push(<Tag key="ct" color="red">投诉 {d.complaintTickets}</Tag>)
        if (d.consultationTotal) parts.push(<Tag key="cs" color="blue">咨询 {d.consultationTotal}</Tag>)
        if (d.internalTraces) parts.push(<Tag key="it" color="orange">溯源 {d.internalTraces}</Tag>)
        if (d.visitEvaluations) parts.push(<Tag key="ve" color="orange">回访 {d.visitEvaluations}</Tag>)
        if (d.pendingActions) {
          parts.push(<Tag key="pa" color="orange">举措 {d.pendingActions}</Tag>)
          if (d.actionOverdue) parts.push(<Tag key="ao" color="red">超期 {d.actionOverdue}</Tag>)
          if (d.actionNear) parts.push(<Tag key="an" color="gold">临近 {d.actionNear}</Tag>)
        }
        if (d.openTodos) parts.push(<Tag key="ot" color="orange">待办 {d.openTodos}</Tag>)
        if (d.discussionPending) parts.push(<Tag key="dp" color="blue">待讨论 {d.discussionPending}</Tag>)
        return <div>{parts}</div>
      },
    },
    {
      title: '负责人',
      key: 'owners',
      width: 96,
      render: (_, record) => record.ownerEmails?.length
        ? <Text type="secondary" style={{ fontSize: 12 }}>{record.ownerEmails.length} 人配置</Text>
        : <Tag color="red">未配置</Tag>,
    },
    {
      title: '需关注',
      key: 'attention',
      width: 110,
      render: (_, record) => record.attentionRoles?.length
        ? record.attentionRoles.map((r) => <Tag key={r}>{r}</Tag>)
        : <Text type="secondary">—</Text>,
    },
  ]

  if (!preview) return null

  return (
    <div className="space-y-3">
      {/* 统计卡 */}
      <div className="grid gap-3 grid-cols-3">
        <div className="page-card p-3 text-center">
          <Text type="secondary" style={{ fontSize: 12 }}>涵盖产品</Text>
          <div><Text strong style={{ fontSize: 24 }}>{preview.products.length}</Text></div>
        </div>
        <div className="page-card p-3 text-center">
          <Text type="secondary" style={{ fontSize: 12 }}>待办总数</Text>
          <div><Text strong style={{ fontSize: 24, color: '#cf1322' }}>{preview.totalCount}</Text></div>
        </div>
        <div className="page-card p-3 text-center">
          <Text type="secondary" style={{ fontSize: 12 }}>收件人</Text>
          <div><Text strong style={{ fontSize: 24 }}>{preview.recipientCount}<Text type="secondary" style={{ fontSize: 12 }}> 人</Text></Text></div>
        </div>
      </div>

      {/* 负责人配置警示行 */}
      {ownerlessProducts.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message={`${ownerlessProducts.length} 个产品有待办但未配置负责人`}
          description={`其待办将无人定向接收：${ownerlessProducts.map((p) => p.productName).join('、')}`}
        />
      )}

      {/* 产品表 */}
      {preview.products.length === 0 ? (
        <Alert type="warning" message="本周期无待办数据，无需发送提醒邮件" showIcon />
      ) : (
        <>
          <Table
            dataSource={preview.products}
            columns={productColumns}
            rowKey="productKey"
            size="small"
            pagination={false}
            scroll={{ y: 300 }}
            rowClassName={(record) => (record.ownerEmails?.length ? '' : 'bg-red-50')}
          />
          {/* 全表类别汇总行 */}
          <Text type="secondary" style={{ fontSize: 12 }}>
            全表汇总：{categoryTotals.filter((t) => t.value > 0).map((t) => `${t.label} ${t.value}`).join(' · ')}
          </Text>
        </>
      )}

      {/* 收件人分组明细（默认收起，12-03 用户拍板） */}
      {preview.recipientEmails?.length > 0 && (
        <Collapse
          activeKey={recipientsOpen ? 'recipients' : ''}
          onChange={(key) => setRecipientsOpen(Boolean(key))}
          size="small"
          items={[{
            key: 'recipients',
            label: <Text type="secondary" style={{ fontSize: 12 }}>收件人明细（{preview.recipientCount} 人，按产品分组）</Text>,
            children: (
              <div className="space-y-1">
                {preview.products.map((p) => (
                  <div key={p.productKey} className="flex gap-2" style={{ fontSize: 12 }}>
                    <Text type="secondary" style={{ width: 96, flexShrink: 0 }}>{p.productName}</Text>
                    {p.ownerEmails?.length
                      ? <Text type="secondary">{p.ownerEmails.join('、')}</Text>
                      : <Text type="danger">未配置负责人（无人定向接收）</Text>}
                  </div>
                ))}
              </div>
            ),
          }]}
        />
      )}
    </div>
  )
}
