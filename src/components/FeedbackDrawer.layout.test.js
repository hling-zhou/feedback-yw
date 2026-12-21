import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 工单详情抽屉三区布局：工单内容 → 工单分析 → 工单分类（锚点导航在标题行）。
 */
describe('FeedbackDrawer layout', () => {
  const src = readFileSync(
    resolve(import.meta.dirname, 'FeedbackDrawer.jsx'),
    'utf8',
  )

  function marker(label) {
    const index = src.indexOf(label)
    expect(index, `missing marker: ${label}`).toBeGreaterThan(-1)
    return index
  }

  it('places anchor nav in drawer title and orders content sections', () => {
    const nav = marker("aria-label={postUse ? '评价详情分区导航' : '工单详情分区导航'}")
    marker('TicketDetailDrawerTitle')
    const meta = marker('metaLine={ticketMetaLine}')
    const content = marker('id="ticket-detail-content"')
    const handling = marker('page-card-title">处理意见（工单原文）</span>')
    const rootCause = marker('page-card-title">根因排查</span>')
    const followUp = marker('回访满意度：')
    const analysis = marker("id={isPostUseLibrary ? 'rating-detail-analysis' : 'ticket-detail-analysis'}")
    const request = marker('shrink-0">客户请求内容</span>')
    const pain = marker('shrink-0">需求痛点挖掘</span>')
    const opt = marker('page-card-title">优化建议</span>')
    const established = marker('page-card-title">确立举措</span>')
    const note = marker('page-card-title">备注</span>')
    const classification = marker("id={isPostUseLibrary ? 'rating-detail-classification' : 'ticket-detail-classification'}")
    const tags = marker('dimension="requestScene"')
    const causeFinal = marker('投诉原因（终判）')
    const causeSwitch = marker('发起投诉原因复核')
    const causeReview = marker('拟复核投诉原因（一/二/三级）')
    marker('申请复核原因')

    expect(src).toMatch(/title=\{[\s\S]*TicketDetailDrawerTitle/)
    expect(src).toContain('justify-center')
    expect(nav).toBeLessThan(meta)
    expect(meta).toBeLessThan(content)
    expect(content).toBeLessThan(handling)
    expect(handling).toBeLessThan(followUp)
    expect(followUp).toBeLessThan(analysis)
    expect(analysis).toBeLessThan(request)
    expect(request).toBeLessThan(pain)
    expect(pain).toBeLessThan(rootCause)
    expect(rootCause).toBeLessThan(opt)
    expect(opt).toBeLessThan(established)
    expect(established).toBeLessThan(note)
    expect(note).toBeLessThan(classification)
    expect(classification).toBeLessThan(tags)
    expect(tags).toBeLessThan(causeFinal)
    expect(causeFinal).toBeLessThan(causeSwitch)
    expect(causeSwitch).toBeLessThan(causeReview)
    expect(src).toContain('complaintCauseReviewEnabled')
    expect(src).toContain('isCompleteComplaintCauseReview')
    expect(src).toContain('closable={{ placement: \'end\' }}')
    expect(src).toContain('TICKET_DETAIL_DRAWER_WIDTH')
    expect(src).toContain('DeleteTicketConfirmModal')
    expect(src).toContain('canDeleteTicket')
    expect(src).toContain("can('deleteData')")
    expect(src).toContain('HandlingOriginalTextModal')
    expect(src).toContain('放大查看')
    expect(src).toContain('复制全文')
    expect(src).toContain('container: copyHostRef.current')
  })

  it('uses rating-specific title, anchors, and journey-only classification', () => {
    expect(src).toContain("{ id: 'rating-detail-content', label: '评价内容' }")
    expect(src).toContain("{ id: 'rating-detail-analysis', label: '评价分析' }")
    expect(src).toContain("{ id: 'rating-detail-classification', label: '评价分类' }")
    expect(src).toContain("{postUse ? '评价详情' : '工单详情'}")
    expect(src).toContain('isPostUseLibrary ? (\n            canEdit ? (')
    // 2026-11-25 双标记：只读态人工复核区渲染条件扩展为「内容非空 或 任一标记」(E1)
    expect(src).toContain('!isPostUseLibrary\n                    && (hasDetailOptimizationContent(feedback)')
    expect(src).toContain('|| feedback.listeningReviewed')
    // 双标记行（编辑态）与 footer 听音块下线
    expect(src).toContain('纳入听音')
    expect(src).toContain('待讨论')
    expect(src).toContain('标记对所有人可见')
    expect(src).toContain("听音 Checkbox 移入「优化建议→人工复核」标记行")
    // 2026-11-26 修正锚定：形态骨架只看已保存态 savedDiscussionStatus（勾选不立即变 Tag，随保存生效）
    expect(src).toContain('const savedDiscussionStatus = normalizeDiscussionStatus(feedback?.discussionStatus)')
    expect(src).toContain("savedDiscussionStatus === 'done' ?")
    expect(src).toContain("checked={discussionStatus === 'pending'}")
    expect(src).toContain('（未保存）')
  })

  it('exposes scroll helper and keeps a single vertical scrollbar on drawer body', () => {
    expect(src).toContain('scrollToTicketDetailSection')
    expect(src).toContain('scrollIntoView')
    expect(src).toContain("section: { overflow: 'hidden' }")
    expect(src).toContain("body: { overflowX: 'hidden', overflowY: 'auto' }")
  })

  it('delegates close to parent and tracks dirty state for leave confirm', () => {
    expect(src).toContain('handleRequestClose')
    expect(src).toContain('areFeedbackDrawerFormSnapshotsEqual')
    expect(src).not.toContain('confirmDiscardFeedbackDrawerEdits')
    expect(src).toContain('onDirtyChange')
    expect(src).toContain('onSavedClose')
    expect(src).toContain('applyFeedbackToForm(merged)')
    expect(src).toContain('onDirtyChange?.(false)')
    expect(src).toContain('TICKET_TODO_MANUAL_RESOLUTION_SELECT_OPTIONS')
    expect(src).toContain('TICKET_TODO_RESOLUTION_SELECT_OPTIONS')
  })

  it('12-15 验收反馈 1b：抽屉重开按 record 落库标注回显确立方式（不误落「新增」）', () => {
    // 初始化链读 record.establishedActionMode（library/manual 透传，缺省回 null 兜底判定）
    expect(src).toContain('const savedMode = record.establishedActionMode')
    expect(src).toContain("savedMode === 'library' || savedMode === 'manual' ? savedMode : null")
    // 保存链 manual 分支条件保持（establishedMode==='manual' 才带 productOverride）
    expect(src).toContain("establishedMode === 'manual' && newActionProductKey?.trim()")
    // 旧形态禁回潮：重开不再恒置 null（兜底误落「新增」的根因形态）
    expect(src).not.toContain('setEstablishedMode(null)\n    setNewActionProductKey')
  })

  it('12-18 设计 D22（D8）：「省代表回访」块按 customerVisitId 取回访记录，不再直读 feedback.customerVisit', () => {
    // 解析入口：resolveCustomerVisit(feedback, customerVisitById)，有 id 走索引、无 id 回退旧快照
    expect(src).toContain("import { resolveCustomerVisit } from '../lib/postUseRating/visitRecords.js'")
    expect(src).toContain('() => resolveCustomerVisit(feedback, customerVisitById)')
    // 块内全部消费局部变量 customerVisit；直读旧快照的形态不再出现（回潮即红）
    expect(src).not.toContain('feedback.customerVisit')
    // 块本身仍在，且以解析结果为门控（带 id 但找不到记录 → 不显示该块）
    expect(src).toContain('{customerVisit ? (')
    expect(src).toContain('page-card-title">省代表回访</span>')
  })
})
