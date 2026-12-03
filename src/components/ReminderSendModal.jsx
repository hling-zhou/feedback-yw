import { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, Button, Checkbox, Modal, Select, Spin, Typography } from 'antd'
import { useInsights } from '../context/InsightsContext.jsx'
import { apiFetch } from '../lib/apiClient.js'
import { buildReminderPeriodOptions } from './reminderPeriodOptions.js'
import ReminderPreviewResult from './ReminderPreviewResult.jsx'

const { Text } = Typography

/**
 * @param {{ open: boolean, onClose: () => void }} props
 */
export default function ReminderSendModal({ open, onClose }) {
  const { periods, currentPeriodId, importMonthSummary, refreshImportMonthSummary } = useInsights()
  const [selectedPeriodId, setSelectedPeriodId] = useState('')
  const [preview, setPreview] = useState(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [skipLlm, setSkipLlm] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendResult, setSendResult] = useState(null)
  const [sendError, setSendError] = useState('')

  useEffect(() => {
    if (open) {
      setSelectedPeriodId(currentPeriodId || '')
      setPreview(null)
      setPreviewError('')
      setSendResult(null)
      setSendError('')
    }
  }, [open, currentPeriodId])

  // 弹窗打开时刷新月度汇总：按数据判定可选周期，导入新数据/他人导入后
  // 无需整页刷新即可选到最新（含预导入的未来）数据月份
  useEffect(() => {
    if (open) void refreshImportMonthSummary?.()
  }, [open, refreshImportMonthSummary])

  const periodOptions = useMemo(
    () => buildReminderPeriodOptions(periods, importMonthSummary?.months ?? null),
    [periods, importMonthSummary],
  )
  const effectivePeriodId = periodOptions.some((o) => o.value === selectedPeriodId)
    ? selectedPeriodId
    : (periodOptions[0]?.value || '')

  const handlePreview = useCallback(async () => {
    setPreviewLoading(true)
    setPreviewError('')
    setPreview(null)
    setSendResult(null)
    try {
      const data = await apiFetch('/api/reminders/preview', {
        method: 'POST',
        body: JSON.stringify({ insightPeriodId: effectivePeriodId }),
      })
      setPreview(data)
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : '预览失败')
    } finally {
      setPreviewLoading(false)
    }
  }, [effectivePeriodId])

  const handleSend = useCallback(async () => {
    setSending(true)
    setSendError('')
    setSendResult(null)
    try {
      const data = await apiFetch('/api/reminders/send', {
        method: 'POST',
        body: JSON.stringify({ insightPeriodId: effectivePeriodId, skipLlm }),
      })
      setSendResult(data)
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '发送失败')
    } finally {
      setSending(false)
    }
  }, [effectivePeriodId, skipLlm])

  return (
    <Modal
      title="发送提醒邮件"
      open={open}
      onCancel={onClose}
      destroyOnClose
      width={960}
      footer={[
        <Button key="cancel" onClick={onClose}>关闭</Button>,
        !sendResult && (
          <Button key="send" type="primary" loading={sending} disabled={!preview || preview?.products?.length === 0} onClick={() => void handleSend()}>
            发送邮件（{preview?.recipientCount || 0} 人）
          </Button>
        ),
      ].filter(Boolean)}
    >
      <div className="space-y-4">
        {/* 周期选择 */}
        <div className="flex items-center gap-3">
          <Text>洞察周期：</Text>
          <Select
            value={effectivePeriodId}
            onChange={setSelectedPeriodId}
            options={periodOptions}
            placeholder="选择洞察周期"
            style={{ width: 200 }}
            showSearch
            optionFilterProp="label"
          />
          <Button onClick={() => void handlePreview()} loading={previewLoading} disabled={!effectivePeriodId}>
            预览
          </Button>
          <Checkbox checked={skipLlm} onChange={(e) => setSkipLlm(e.target.checked)}>
            跳过 LLM
          </Checkbox>
        </div>

        {/* 预览错误 */}
        {previewError && (
          <Alert type="error" message={previewError} showIcon closable onClose={() => setPreviewError('')} />
        )}

        {/* 预览 loading */}
        {previewLoading && <div className="text-center py-8"><Spin tip="正在查询待办数据..." /></div>}

        {/* 预览结果（统计卡/警示行/负责人列/分组明细默认收起——ReminderPreviewResult） */}
        {preview && !previewLoading && <ReminderPreviewResult preview={preview} />}

        {/* 发送结果 */}
        {sendResult && (
          <Alert
            type="success"
            showIcon
            message={`邮件已发送！`}
            description={`已发送给 ${sendResult.recipientCount} 人，涵盖 ${sendResult.productCount} 个产品，共 ${sendResult.totalCount} 项待处理事项。周期：${sendResult.periodLabel}`}
          />
        )}

        {/* 发送错误 */}
        {sendError && (
          <Alert type="error" message={sendError} showIcon closable onClose={() => setSendError('')} />
        )}
      </div>
    </Modal>
  )
}
