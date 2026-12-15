import { describe, expect, it } from 'vitest'
import {
  buildActionItemSnapshotsFromRecord,
  buildActionItemProductFields,
  buildClearEstablishedActionRecordPatch,
  buildFirstTicketSnapshotSyncPatch,
  buildLinkedEstablishedActionRecordPatch,
  buildManualEstablishedActionUpsertPayload,
  buildSnapshotPatchForEmptyFields,
  buildSnapshotPatchOnTicketLink,
  formatActionItemOptionLabel,
} from './establishedActionLibrary.js'

describe('establishedActionLibrary', () => {
  // 测试构造字段只是 FeedbackRecord 的子集（快照函数只读这些），cast 免逐用例补全字段
  const record = /** @type {import('../lib/types.js').FeedbackRecord} */ ({
    id: 'r1',
    ticketId: 'T-100',
    dataSourceType: 'complaint_ticket',
    productKey: 'vpc',
    productSpec: '虚拟私有云',
    problemType: '故障',
    journeyL1: '使用',
    painPoint: '连接失败',
    problemSummary: '连接失败',
  })

  it('buildManualEstablishedActionUpsertPayload includes snapshots and status', () => {
    const payload = buildManualEstablishedActionUpsertPayload(record, {
      content: '  优化预检  ',
      scheduleAt: '2026-09-01',
    })
    expect(payload.content).toBe('优化预检')
    expect(payload.status).toBe('in_progress')
    expect(payload.productKey).toBe('vpc')
    expect(payload.painPointSnapshot).toBe('连接失败')
    expect(payload.problemTypeSnapshot).toBe('故障')
    expect(payload.journeyL1Snapshot).toBe('使用')
    expect(payload.journeyL2Snapshot).toBe('')
    expect(payload.detail).toBe('')
  })

  it('empty schedule maps to pending_evaluation', () => {
    const payload = buildManualEstablishedActionUpsertPayload(record, {
      content: '举措',
      scheduleAt: '',
    })
    expect(payload.status).toBe('pending_evaluation')
  })

  it('buildLinkedEstablishedActionRecordPatch writes R4 fields', () => {
    const patch = buildLinkedEstablishedActionRecordPatch({
      id: 'act-1',
      content: '库内举措',
      detail: '补充说明',
      status: 'in_progress',
      scheduleAt: '2026-10-01',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(patch).toEqual({
      establishedAction: '库内举措',
      manualReviewOptimization: '库内举措',
      establishedActionDetail: '补充说明',
      actionId: 'act-1',
      actionSchedule: '2026-10-01',
      // 12-15 验收反馈 1b：库选 patch 落 'library' 标注（Radio 回显不误落「新增」）
      establishedActionMode: 'library',
    })
  })

  it('buildLinkedEstablishedActionRecordPatch uses derived schedule for requirement-linked actions', () => {
    const patch = buildLinkedEstablishedActionRecordPatch({
      id: 'act-req',
      content: '测试-云专线',
      detail: '',
      status: 'suspended',
      scheduleAt: '2026-06-01',
      linkedRequirementTicketIds: ['REQ-002', 'REQ-001'],
      requirementLinkMode: true,
      derivedStatus: 'in_progress',
      derivedScheduleAt: '2026-05-14',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })
    expect(patch.actionSchedule).toBe('2026-05-14')
  })

  it('formatActionItemOptionLabel shows derived status and schedule for requirement-linked actions', () => {
    const label = formatActionItemOptionLabel({
      id: 'act-req',
      content: '测试-云专线',
      status: 'suspended',
      scheduleAt: '2026-06-01',
      linkedRequirementTicketIds: ['REQ-002'],
      requirementLinkMode: true,
      derivedStatus: 'in_progress',
      derivedScheduleAt: '2026-05-14',
      createdAt: '',
      updatedAt: '',
    })
    expect(label).toContain('进行中')
    expect(label).toContain('2026-05-14')
    expect(label).not.toContain('2026-06-01')
    expect(label).not.toContain('挂起')
  })

  it('buildClearEstablishedActionRecordPatch clears link fields', () => {
    expect(buildClearEstablishedActionRecordPatch()).toEqual({
      establishedAction: '',
      manualReviewOptimization: '',
      establishedActionDetail: '',
      actionId: '',
      actionSchedule: '',
      // 12-15 验收反馈 1b：无确立结果时模式标注一并清空
      establishedActionMode: '',
    })
  })

  it('formatActionItemOptionLabel includes status and schedule hint', () => {
    const label = formatActionItemOptionLabel({
      id: 'a',
      content: '测试举措',
      status: 'pending_evaluation',
      scheduleAt: '',
      createdAt: '',
      updatedAt: '',
    })
    expect(label).toContain('待评估')
    expect(label).toContain('测试举措')
  })

  it('buildActionItemSnapshotsFromRecord reads pain point display path', () => {
    expect(buildActionItemSnapshotsFromRecord(record).painPointSnapshot).toBe('连接失败')
  })

  it('buildActionItemProductFields prefers target product over spec name', () => {
    expect(
      buildActionItemProductFields({
        productKey: 'eip',
        product: '弹性公网IP',
        productSpec: '弹性公网IP-移动IP',
      }),
    ).toEqual({
      productKey: 'eip',
      productName: '弹性公网IP',
    })
  })

  it('buildManualEstablishedActionUpsertPayload uses target product name for EIP', () => {
    const payload = buildManualEstablishedActionUpsertPayload(
      {
        ...record,
        productKey: 'eip',
        product: '弹性公网IP',
        productSpec: '弹性公网IP-移动IP',
      },
      { content: '优化绑定流程', scheduleAt: '' },
    )
    expect(payload.productName).toBe('弹性公网IP')
  })

  it('buildFirstTicketSnapshotSyncPatch only for first linked ticket', () => {
    const item = {
      id: 'act-1',
      content: '举措',
      status: 'pending_evaluation',
      linkedTicketIds: ['T-100', 'T-200'],
      createdAt: '',
      updatedAt: '',
    }
    expect(buildFirstTicketSnapshotSyncPatch(item, record)).toEqual({
      painPointSnapshot: '连接失败',
      problemTypeSnapshot: '故障',
      journeyL1Snapshot: '使用',
      journeyL2Snapshot: '',
    })
    expect(
      buildFirstTicketSnapshotSyncPatch(item, { ...record, ticketId: 'T-200' }),
    ).toBeNull()
  })

  it('buildSnapshotPatchForEmptyFields only fills missing snapshot fields', () => {
    const item = {
      id: 'act-2',
      content: '举措',
      status: 'pending_evaluation',
      problemTypeSnapshot: '已有类型',
      linkedTicketIds: [],
      createdAt: '',
      updatedAt: '',
    }
    expect(buildSnapshotPatchForEmptyFields(item, record)).toEqual({
      painPointSnapshot: '连接失败',
      journeyL1Snapshot: '使用',
      productKey: 'vpc',
      productName: '虚拟私有云',
    })
  })

  it('buildSnapshotPatchOnTicketLink fills empty fields on first link', () => {
    const item = {
      id: 'act-3',
      content: '举措',
      status: 'pending_evaluation',
      linkedTicketIds: [],
      createdAt: '',
      updatedAt: '',
    }
    expect(buildSnapshotPatchOnTicketLink(item, record)).toEqual({
      painPointSnapshot: '连接失败',
      problemTypeSnapshot: '故障',
      journeyL1Snapshot: '使用',
      productKey: 'vpc',
      productName: '虚拟私有云',
    })
  })

  it('buildSnapshotPatchForEmptyFields preserves existing 问题', () => {
    const item = {
      id: 'act-4',
      content: '举措',
      status: 'pending_evaluation',
      painPointSnapshot: '已有问题描述',
      linkedTicketIds: [],
      createdAt: '',
      updatedAt: '',
    }
    expect(buildSnapshotPatchForEmptyFields(item, record)?.painPointSnapshot).toBeUndefined()
  })

  // V3（12-14 C2）：「新增」面板 productOverride——归属可改、快照仍取宿主记录。
  describe('productOverride（V3 需求 1）', () => {
    it('override 落库：productKey/productName 用下拉值，快照不随归属变化', () => {
      const payload = buildManualEstablishedActionUpsertPayload(record, {
        content: '跨产品举措',
        scheduleAt: '2026-09-01',
        productOverride: { productKey: 'eip', productName: '弹性公网IP' },
      })
      expect(payload.productKey).toBe('eip')
      expect(payload.productName).toBe('弹性公网IP')
      // 快照仍取宿主记录（vpc 工单的证据），不随归属变
      expect(payload.painPointSnapshot).toBe('连接失败')
      expect(payload.problemTypeSnapshot).toBe('故障')
      expect(payload.journeyL1Snapshot).toBe('使用')
    })

    it('不传 override 维持宿主产品（向后兼容）', () => {
      const payload = buildManualEstablishedActionUpsertPayload(record, {
        content: '常规举措',
        scheduleAt: '',
      })
      expect(payload.productKey).toBe('vpc')
      expect(payload.productName).toBe('虚拟私有云')
    })

    it('override productKey 空串 = 无效不生效（不覆盖宿主产品）', () => {
      const payload = buildManualEstablishedActionUpsertPayload(record, {
        content: '空 override',
        scheduleAt: '',
        productOverride: { productKey: '  ', productName: '' },
      })
      expect(payload.productKey).toBe('vpc')
      expect(payload.productName).toBe('虚拟私有云')
    })

    it('override productName 缺省回退 key 本身', () => {
      const payload = buildManualEstablishedActionUpsertPayload(record, {
        content: '只有 key 的 override',
        scheduleAt: '',
        productOverride: { productKey: 'shared_bw' },
      })
      expect(payload.productKey).toBe('shared_bw')
      expect(payload.productName).toBe('shared_bw')
    })
  })
})
