import { describe, expect, it } from 'vitest'
import {
  buildFeedbacksUrl,
  buildFeedbacksTicketFilterHref,
  buildFollowUpDrillDownUrl,
  buildTicketWorkbenchDrillDownUrl,
  drillDownFieldParam,
  DISCUSSION_STATUS_FILTER_OPTIONS,
  EMPTY_FILTER_TOKEN,
  isFollowUpEnrichableRecord,
  LISTENING_REVIEWED_FILTER_OPTIONS,
  matchesCustomerNamesFilter,
  matchesCustomProblemCategoryFilter,
  matchesDiscussionStatusFeedbackFilter,
  matchesFollowUpFilters,
  matchesOptionalTextFilter,
  matchesProblemCauseSourceFilter,
  parseFeedbackFollowUpSearchParams,
  parseCustomerNamesParam,
  parseFeedbackSearchParams,
  parseProblemCauseSourceParam,
  patchFeedbackFollowUpSearchParams,
  patchFeedbackSearchParams,
  matchesHandlingKeywordFilter,
  matchesListeningReviewedFilter,
} from './feedbackFilters.js'

const withFollowUp = {
  id: '1',
  dataSourceType: 'complaint_ticket',
  followUpSatisfaction: {
    followUpTicketId: 'FH-1',
    followUpSuccessful: true,
    score: 9,
    problemResolved: 'unresolved',
    dissatisfiedReasonParts: { overallService: '响应慢' },
  },
}

const withoutFollowUp = {
  id: '2',
  dataSourceType: 'complaint_ticket',
}

const score10 = {
  id: '3',
  dataSourceType: 'consultation_ticket',
  followUpSatisfaction: {
    followUpTicketId: 'FH-2',
    followUpSuccessful: true,
    score: 10,
    problemResolved: 'resolved',
  },
}

describe('feedbackFilters', () => {
  it('isFollowUpEnrichableRecord applies to complaint and consultation only', () => {
    expect(isFollowUpEnrichableRecord(withFollowUp)).toBe(true)
    expect(isFollowUpEnrichableRecord({ dataSourceType: 'post_use_rating' })).toBe(false)
  })

  it('matchesFollowUpFilters by presence and score', () => {
    expect(matchesFollowUpFilters(withFollowUp, { followUp: 'has' })).toBe(true)
    expect(matchesFollowUpFilters(withoutFollowUp, { followUp: 'has' })).toBe(false)
    expect(matchesFollowUpFilters(withoutFollowUp, { followUp: 'none' })).toBe(true)
    expect(matchesFollowUpFilters(score10, { followUp: '10' })).toBe(true)
    expect(matchesFollowUpFilters(withFollowUp, { followUp: '10' })).toBe(false)
    expect(matchesFollowUpFilters(withFollowUp, { followUp: 'non10' })).toBe(true)
  })

  it('matchesFollowUpFilters by problem resolved', () => {
    expect(matchesFollowUpFilters(withFollowUp, { followUpResolved: 'unresolved' })).toBe(true)
    expect(matchesFollowUpFilters(withFollowUp, { followUpResolved: 'resolved' })).toBe(false)
    expect(matchesFollowUpFilters(withoutFollowUp, { followUpResolved: 'resolved' })).toBe(false)
  })

  it('matchesFollowUpFilters by reasonDim', () => {
    expect(matchesFollowUpFilters(withFollowUp, { reasonDim: 'overallService' })).toBe(true)
    expect(matchesFollowUpFilters(withFollowUp, { reasonDim: 'staffAttitudeReason' })).toBe(false)
  })

  it('parseFeedbackSearchParams includes ticket ids and drill-down fields', () => {
    const parsed = parseFeedbackSearchParams(
      new URLSearchParams(
        'product=VPC&source=complaint_ticket&ticketIds=A%2CB&customerNames=%E5%AE%A2%E6%88%B7A%2C%E5%AE%A2%E6%88%B7B&ticketDateFrom=2026-05-01&followUp=non10&handlingKeyword=%E5%B8%A6%E5%AE%BD',
      ),
    )
    expect(parsed.product).toBe('VPC')
    expect(parsed.dataSource).toBe('complaint_ticket')
    expect(parsed.ticketIds).toEqual(['A', 'B'])
    expect(parsed.customerNames).toEqual(['客户A', '客户B'])
    expect(parsed.ticketDateFrom).toBe('2026-05-01')
    expect(parsed.followUp).toBe('non10')
    expect(parsed.handlingKeyword).toBe('带宽')
  })

  it('parses singular ticketId into ticketIds filter and prefers ticketIds', () => {
    expect(parseFeedbackSearchParams(new URLSearchParams('ticketId=T-1')).ticketIds).toEqual(['T-1'])
    expect(
      parseFeedbackSearchParams(new URLSearchParams('ticketId=OLD&ticketIds=A%2CB')).ticketIds,
    ).toEqual(['A', 'B'])
  })

  it('buildFeedbacksTicketFilterHref uses ticketIds without opening a single-ticket param', () => {
    expect(buildFeedbacksTicketFilterHref('T-1')).toBe('/feedbacks?ticketIds=T-1')
    expect(buildFeedbacksTicketFilterHref('')).toBe('/feedbacks')
  })

  it('parseFeedbackSearchParams includes post-use rating filters', () => {
    const parsed = parseFeedbackSearchParams(
      new URLSearchParams('ratingScore=non10&channel=sms&commentKeyword=%E5%BB%B6%E8%BF%9F'),
    )
    expect(parsed.ratingScore).toBe('non10')
    expect(parsed.channel).toBe('sms')
    expect(parsed.commentKeyword).toBe('延迟')
  })

  it('patchFeedbackSearchParams round-trip', () => {
    const next = patchFeedbackSearchParams(new URLSearchParams('product=VPC'), {
      product: '',
      journeyL1: '开通',
      ticketIds: 'T-1,T-2',
      customerNames: '客户A,客户B',
      handlingKeyword: '安全组',
    })
    expect(next.get('product')).toBeNull()
    expect(next.get('journeyL1')).toBe('开通')
    expect(next.get('ticketIds')).toBe('T-1,T-2')
    expect(next.get('customerNames')).toBe('客户A,客户B')
    expect(next.get('handlingKeyword')).toBe('安全组')
  })

  it('parses and patches ticketIdSet without putting ids in ticketIds', () => {
    const parsed = parseFeedbackSearchParams(new URLSearchParams('source=complaint_ticket&ticketIdSet=abc-1'))
    expect(parsed.ticketIdSet).toBe('abc-1')
    expect(parsed.ticketIds).toEqual([])
    const next = patchFeedbackSearchParams(new URLSearchParams('ticketIdSet=abc-1&source=complaint_ticket'), {
      ticketIdSet: '',
    })
    expect(next.get('ticketIdSet')).toBeNull()
    expect(next.get('source')).toBe('complaint_ticket')
  })

  it('patchFeedbackSearchParams round-trips post-use rating filters', () => {
    const next = patchFeedbackSearchParams(new URLSearchParams(), {
      ratingScore: 'lt7',
      channel: 'console',
      commentKeyword: '卡顿',
    })
    expect(next.get('ratingScore')).toBe('lt7')
    expect(next.get('channel')).toBe('console')
    expect(next.get('commentKeyword')).toBe('卡顿')
  })

  it('customProblemCategoryKeyword round-trips through parse / patch / buildFeedbacksUrl', () => {
    const raw = '带宽, 创建失败'
    const parsed = parseFeedbackSearchParams(
      new URLSearchParams(`customProblemCategoryKeyword=${encodeURIComponent(raw)}`),
    )
    expect(parsed.customProblemCategoryKeyword).toBe(raw)

    const patched = patchFeedbackSearchParams(new URLSearchParams('product=VPC'), {
      customProblemCategoryKeyword: raw,
    })
    expect(patched.get('customProblemCategoryKeyword')).toBe(raw)
    // 清空：空值必须从 URL 删除，不能残留空参数
    const cleared = patchFeedbackSearchParams(patched, { customProblemCategoryKeyword: '' })
    expect(cleared.has('customProblemCategoryKeyword')).toBe(false)
    expect(cleared.get('product')).toBe('VPC')

    // 序列化形态以 URLSearchParams 为准（空格编码为 +，与 encodeURIComponent 的 %20 解析等价）
    const expectedQuery = new URLSearchParams({ customProblemCategoryKeyword: raw }).toString()
    expect(buildFeedbacksUrl({ customProblemCategoryKeyword: raw })).toBe(`/feedbacks?${expectedQuery}`)
    expect(new URLSearchParams(expectedQuery).get('customProblemCategoryKeyword')).toBe(raw)
    expect(buildFeedbacksUrl({ customProblemCategoryKeyword: '  ' })).toBe('/feedbacks')
  })

  it('matchesHandlingKeywordFilter does case-insensitive substring match on handlingText', () => {
    const record = { handlingText: '已协助客户调整 SecurityGroup 并复测通过' }
    expect(matchesHandlingKeywordFilter(record, '')).toBe(true)
    expect(matchesHandlingKeywordFilter(record, 'securitygroup')).toBe(true)
    expect(matchesHandlingKeywordFilter(record, '调整')).toBe(true)
    expect(matchesHandlingKeywordFilter(record, '带宽')).toBe(false)
    expect(matchesHandlingKeywordFilter({ handlingText: '' }, '调整')).toBe(false)
  })

  it('matchesHandlingKeywordFilter treats \\N as empty and falls back to rawText', () => {
    expect(matchesHandlingKeywordFilter({ handlingText: '\\N' }, '调整')).toBe(false)
    expect(matchesHandlingKeywordFilter({ handlingText: '\\N', rawText: '客户反馈带宽不够' }, '带宽')).toBe(true)
    expect(matchesHandlingKeywordFilter({ handlingText: '', rawText: '安全组规则限制' }, '安全组')).toBe(true)
  })

  it('matchesHandlingKeywordFilter falls back to sourceColumns when handlingText/rawText are absent (list projection)', () => {
    // 模拟 API 列表投影裁剪了 handlingText/rawText，但 sourceColumns 保留
    const record = {
      sourceColumns: {
        '处理意见': '已协助客户调整安全组规则',
        '受理内容': '客户反馈带宽不够',
      },
    }
    expect(matchesHandlingKeywordFilter(record, '安全组')).toBe(true)
    expect(matchesHandlingKeywordFilter(record, '带宽')).toBe(true)
    expect(matchesHandlingKeywordFilter(record, 'VPC')).toBe(false)
    // sourceColumns 中 \N 也当空
    const recordN = { sourceColumns: { '处理意见': '\\N', '受理内容': '客户咨询带宽配额' } }
    expect(matchesHandlingKeywordFilter(recordN, '带宽')).toBe(true)
    expect(matchesHandlingKeywordFilter(recordN, '安全组')).toBe(false)
    // 优先用 handlingText，其次才回退
    const recordMixed = {
      handlingText: '处理意见正文',
      sourceColumns: { '处理意见': 'sourceColumns回退值', '受理内容': '受理内容回退值' },
    }
    expect(matchesHandlingKeywordFilter(recordMixed, '正文')).toBe(true)
    expect(matchesHandlingKeywordFilter(recordMixed, '回退值')).toBe(true)
  })

  it('matchesCustomProblemCategoryFilter: 空关键字恒真，空字段不命中', () => {
    expect(matchesCustomProblemCategoryFilter({ customProblemCategory: '开通失败' }, '')).toBe(true)
    expect(matchesCustomProblemCategoryFilter({ customProblemCategory: '开通失败' }, '   ')).toBe(true)
    // 只输入分隔符也算未启用
    expect(matchesCustomProblemCategoryFilter({ customProblemCategory: '开通失败' }, ' , ')).toBe(true)
    expect(matchesCustomProblemCategoryFilter({ customProblemCategory: '开通失败' }, null)).toBe(true)
    // 字段为空/缺省/仅空白：带关键字时不命中
    expect(matchesCustomProblemCategoryFilter({ customProblemCategory: '' }, '开通')).toBe(false)
    expect(matchesCustomProblemCategoryFilter({}, '开通')).toBe(false)
    expect(matchesCustomProblemCategoryFilter(null, '开通')).toBe(false)
    expect(matchesCustomProblemCategoryFilter({ customProblemCategory: '   ' }, '开通')).toBe(false)
  })

  it('matchesCustomProblemCategoryFilter: 子串 + 大小写不敏感', () => {
    const record = { customProblemCategory: 'ECS 创建失败 SecurityGroup' }
    expect(matchesCustomProblemCategoryFilter(record, '创建失败')).toBe(true)
    expect(matchesCustomProblemCategoryFilter(record, 'ecs')).toBe(true)
    expect(matchesCustomProblemCategoryFilter(record, 'securitygroup')).toBe(true)
    expect(matchesCustomProblemCategoryFilter(record, '删除')).toBe(false)
  })

  it('matchesCustomProblemCategoryFilter: 空格/逗号/顿号分词，任一命中即匹配（12-16 拍板）', () => {
    const failed = { customProblemCategory: '实例创建失败' }
    const slow = { customProblemCategory: '带宽限速' }
    const other = { customProblemCategory: '工单流转异常' }
    // 半角逗号
    expect(matchesCustomProblemCategoryFilter(failed, '带宽, 创建失败')).toBe(true)
    expect(matchesCustomProblemCategoryFilter(slow, '带宽, 创建失败')).toBe(true)
    expect(matchesCustomProblemCategoryFilter(other, '带宽, 创建失败')).toBe(false)
    // 全角逗号
    expect(matchesCustomProblemCategoryFilter(failed, '带宽，创建失败')).toBe(true)
    // 空格分隔
    expect(matchesCustomProblemCategoryFilter(failed, '带宽 限速')).toBe(false)
    expect(matchesCustomProblemCategoryFilter(failed, '带宽 创建失败')).toBe(true)
    // 顿号
    expect(matchesCustomProblemCategoryFilter(slow, '创建失败、限速')).toBe(true)
    // 多余空白与空分词不干扰
    expect(matchesCustomProblemCategoryFilter(failed, '  带宽 ,,  创建失败  ')).toBe(true)
  })

  it('matchesCustomProblemCategoryFilter: 咨询/用后即评工单无该字段，带关键字时不命中（仅投诉有值）', () => {
    // 列表投影下发的非投诉记录：字段缺省
    expect(
      matchesCustomProblemCategoryFilter(
        { dataSourceType: 'consultation_ticket', rawText: '客户咨询开通失败怎么办' },
        '开通失败',
      ),
    ).toBe(false)
    expect(
      matchesCustomProblemCategoryFilter(
        { dataSourceType: 'post_use_rating', comment: '开通失败' },
        '开通失败',
      ),
    ).toBe(false)
  })

  it('matchesListeningReviewedFilter by yes/no', () => {
    expect(matchesListeningReviewedFilter({ listeningReviewed: true }, '')).toBe(true)
    expect(matchesListeningReviewedFilter({ listeningReviewed: true }, 'yes')).toBe(true)
    expect(matchesListeningReviewedFilter({ listeningReviewed: false }, 'yes')).toBe(false)
    expect(matchesListeningReviewedFilter({ listeningReviewed: false }, 'no')).toBe(true)
    expect(matchesListeningReviewedFilter({ listeningReviewed: true }, 'no')).toBe(false)
    expect(matchesListeningReviewedFilter({}, 'no')).toBe(true)
  })

  it('parseFeedbackSearchParams includes listeningReviewed', () => {
    const parsed = parseFeedbackSearchParams(new URLSearchParams('listeningReviewed=yes'))
    expect(parsed.listeningReviewed).toBe('yes')
    expect(parseFeedbackSearchParams(new URLSearchParams('listeningReviewed=maybe')).listeningReviewed).toBe(
      '',
    )
  })

  it('matchesDiscussionStatusFeedbackFilter by none/pending/done（四态匹配）', () => {
    // 全部（''）恒匹配
    expect(matchesDiscussionStatusFeedbackFilter({ discussionStatus: 'pending' }, '')).toBe(true)
    expect(matchesDiscussionStatusFeedbackFilter({}, '')).toBe(true)
    // 未标记：undefined / 空串 / 非法值归一后都算未标记
    expect(matchesDiscussionStatusFeedbackFilter({}, 'none')).toBe(true)
    expect(matchesDiscussionStatusFeedbackFilter({ discussionStatus: '' }, 'none')).toBe(true)
    expect(matchesDiscussionStatusFeedbackFilter({ discussionStatus: 'garbage' }, 'none')).toBe(true)
    expect(matchesDiscussionStatusFeedbackFilter({ discussionStatus: 'pending' }, 'none')).toBe(false)
    // 待讨论 / 已讨论
    expect(matchesDiscussionStatusFeedbackFilter({ discussionStatus: 'pending' }, 'pending')).toBe(true)
    expect(matchesDiscussionStatusFeedbackFilter({ discussionStatus: 'done' }, 'pending')).toBe(false)
    expect(matchesDiscussionStatusFeedbackFilter({ discussionStatus: 'done' }, 'done')).toBe(true)
    expect(matchesDiscussionStatusFeedbackFilter({ discussionStatus: 'pending' }, 'done')).toBe(false)
  })

  it('parseFeedbackSearchParams includes discussionStatus（含非法值归一）', () => {
    expect(
      parseFeedbackSearchParams(new URLSearchParams('discussionStatus=pending')).discussionStatus,
    ).toBe('pending')
    expect(
      parseFeedbackSearchParams(new URLSearchParams('discussionStatus=none')).discussionStatus,
    ).toBe('none')
    expect(
      parseFeedbackSearchParams(new URLSearchParams('discussionStatus=done')).discussionStatus,
    ).toBe('done')
    // 非法值归一为全部（旧书签兼容）
    expect(
      parseFeedbackSearchParams(new URLSearchParams('discussionStatus=xxx')).discussionStatus,
    ).toBe('')
    expect(parseFeedbackSearchParams(new URLSearchParams('')).discussionStatus).toBe('')
  })

  it('discussionStatus URL 往返：patchFeedbackSearchParams / buildFeedbacksUrl / feedbackFiltersToUrlPatch 同源', () => {
    const patched = patchFeedbackSearchParams(new URLSearchParams(), { discussionStatus: 'pending' })
    expect(patched.get('discussionStatus')).toBe('pending')
    const cleared = patchFeedbackSearchParams(patched, { discussionStatus: '' })
    expect(cleared.get('discussionStatus')).toBe(null)
    const url = buildFeedbacksUrl({ discussionStatus: 'done' })
    expect(url).toContain('discussionStatus=done')
    expect(buildFeedbacksUrl({ discussionStatus: '' })).not.toContain('discussionStatus')
  })

  it('听音筛选选项文案 = 已纳入/未纳入（2026-11-25 拍板，param 值 yes/no 不变）', () => {
    expect(LISTENING_REVIEWED_FILTER_OPTIONS.find((o) => o.value === 'yes')?.label).toBe('已纳入')
    expect(LISTENING_REVIEWED_FILTER_OPTIONS.find((o) => o.value === 'no')?.label).toBe('未纳入')
  })

  it('讨论状态筛选选项四态（全部/未标记/待讨论/已讨论）', () => {
    expect(DISCUSSION_STATUS_FILTER_OPTIONS.map((o) => o.value)).toEqual(['', 'none', 'pending', 'done'])
    expect(DISCUSSION_STATUS_FILTER_OPTIONS.map((o) => o.label)).toEqual([
      '全部讨论状态',
      '未标记',
      '待讨论',
      '已讨论',
    ])
  })

  it('matchesCustomerNamesFilter by substring match (case-insensitive)', () => {
    expect(matchesCustomerNamesFilter({ customerName: '客户A' }, ['客户A'])).toBe(true)
    expect(matchesCustomerNamesFilter({ customerName: '客户A' }, ['客户B'])).toBe(false)
    expect(matchesCustomerNamesFilter({ customerName: '' }, ['客户A'])).toBe(false)
    expect(matchesCustomerNamesFilter({ customerName: '客户A' }, [])).toBe(true)
    // 子串匹配：输入部分名称也能命中
    expect(matchesCustomerNamesFilter({ customerName: '福州鑫广泰工贸有限公司' }, ['鑫广泰'])).toBe(true)
    expect(matchesCustomerNamesFilter({ customerName: '福州鑫广泰工贸有限公司' }, ['福州'])).toBe(true)
    expect(matchesCustomerNamesFilter({ customerName: '福州鑫广泰工贸有限公司' }, ['厦门'])).toBe(false)
    // 多个关键词：任一命中即通过
    expect(matchesCustomerNamesFilter({ customerName: '中国铁塔股份有限公司' }, ['福州', '铁塔'])).toBe(true)
    // customerName 为空时回退到 sourceColumns['集团名称']
    expect(matchesCustomerNamesFilter({ customerName: '', sourceColumns: { '集团名称': '中国铁塔股份有限公司' } }, ['铁塔'])).toBe(true)
    expect(matchesCustomerNamesFilter({ customerName: '', sourceColumns: { '集团名称': '中国铁塔股份有限公司' } }, ['厦门'])).toBe(false)
    expect(matchesCustomerNamesFilter({ sourceColumns: { '集团名称': '福州鑫广泰' } }, ['鑫广泰'])).toBe(true)
    // customerName 和 sourceColumns 都没有时搜不到
    expect(matchesCustomerNamesFilter({ customerName: '', sourceColumns: {} }, ['铁塔'])).toBe(false)
    expect(parseCustomerNamesParam('客户A,%E5%AE%A2%E6%88%B7B')).toEqual(['客户A', '客户B'])
  })

  it('parseFeedbackFollowUpSearchParams and patch round-trip', () => {
    const parsed = parseFeedbackFollowUpSearchParams(
      new URLSearchParams('followUp=non10&followUpResolved=unresolved&reasonDim=overallService&requestScene=报障'),
    )
    expect(parsed).toEqual({
      followUp: 'non10',
      followUpResolved: 'unresolved',
      reasonDim: 'overallService',
      requestScene: '报障',
      ticketDateFrom: null,
      ticketDateTo: null,
    })

    const next = patchFeedbackFollowUpSearchParams(new URLSearchParams('product=VPC'), {
      followUp: '10',
      followUpResolved: '',
    })
    expect(next.get('product')).toBe('VPC')
    expect(next.get('followUp')).toBe('10')
    expect(next.has('followUpResolved')).toBe(false)
  })

  it('buildFeedbacksUrl encodes drill-down params', () => {
    expect(
      buildFeedbacksUrl({
        followUp: 'non10',
        product: '云主机',
        customerNames: '客户A',
        lane: 'post_use',
        requestScene: '报障',
      }),
    ).toBe('/feedbacks?product=%E4%BA%91%E4%B8%BB%E6%9C%BA&requestScene=%E6%8A%A5%E9%9A%9C&followUp=non10&customerNames=%E5%AE%A2%E6%88%B7A&lane=post_use')
  })

  it('builds a visit drill-down with period and product', () => {
    const url = buildFeedbacksUrl({
      periodId: 'period:quarter:2026-Q2',
      product: '弹性公网IP',
      lane: 'post_use',
      view: 'visit',
    })
    const params = new URL(url, 'https://example.test').searchParams
    expect(params.get('periodId')).toBe('period:quarter:2026-Q2')
    expect(params.get('product')).toBe('弹性公网IP')
    expect(params.get('lane')).toBe('post_use')
    expect(params.get('view')).toBe('visit')
  })

  it('buildFollowUpDrillDownUrl defaults followUp to non10', () => {
    expect(
      buildFollowUpDrillDownUrl({
        productName: '云主机',
        problemType: '故障',
        reasonDim: 'overallService',
      }),
    ).toBe(
      '/feedbacks?product=%E4%BA%91%E4%B8%BB%E6%9C%BA&problemType=%E6%95%85%E9%9A%9C&followUp=non10&reasonDim=overallService',
    )
  })

  it('buildTicketWorkbenchDrillDownUrl encodes ticket tab drill-down params', () => {
    expect(
      buildTicketWorkbenchDrillDownUrl({
        source: 'complaint_ticket',
        month: '2026-04',
        product: '云主机',
        requestScene: '报障',
      }),
    ).toBe(
      '/feedbacks?month=2026-04&product=%E4%BA%91%E4%B8%BB%E6%9C%BA&requestScene=%E6%8A%A5%E9%9A%9C&source=complaint_ticket',
    )
  })

  it('matchesOptionalTextFilter supports __empty__ for unclassified drill-down', () => {
    expect(matchesOptionalTextFilter('', EMPTY_FILTER_TOKEN)).toBe(true)
    expect(matchesOptionalTextFilter('报障', EMPTY_FILTER_TOKEN)).toBe(false)
    expect(drillDownFieldParam('未分类')).toBe(EMPTY_FILTER_TOKEN)
    expect(drillDownFieldParam('报障')).toBe('报障')
  })

  it('parseProblemCauseSourceParam accepts auto/manual only', () => {
    expect(parseProblemCauseSourceParam('auto')).toBe('auto')
    expect(parseProblemCauseSourceParam('manual')).toBe('manual')
    expect(parseProblemCauseSourceParam('')).toBe('')
    expect(parseProblemCauseSourceParam('bogus')).toBe('')
  })

  it('matchesProblemCauseSourceFilter matches manual/auto root cause source', () => {
    const manual = { rootCauseReview: '人工复核根因' }
    const auto = { rootCause: '自动根因' }
    const none = {}
    expect(matchesProblemCauseSourceFilter(manual, '')).toBe(true)
    expect(matchesProblemCauseSourceFilter(manual, 'manual')).toBe(true)
    expect(matchesProblemCauseSourceFilter(manual, 'auto')).toBe(false)
    expect(matchesProblemCauseSourceFilter(auto, 'auto')).toBe(true)
    expect(matchesProblemCauseSourceFilter(auto, 'manual')).toBe(false)
    expect(matchesProblemCauseSourceFilter(none, 'auto')).toBe(false)
    expect(matchesProblemCauseSourceFilter(none, 'manual')).toBe(false)
  })

  it('parseFeedbackSearchParams includes problemCauseSource', () => {
    const parsed = parseFeedbackSearchParams(new URLSearchParams('problemCauseSource=manual'))
    expect(parsed.problemCauseSource).toBe('manual')
    expect(parseFeedbackSearchParams(new URLSearchParams('problemCauseSource=bad')).problemCauseSource).toBe('')
  })

  it('patchFeedbackSearchParams round-trips problemCauseSource', () => {
    const next = patchFeedbackSearchParams(new URLSearchParams(), { problemCauseSource: 'auto' })
    expect(next.get('problemCauseSource')).toBe('auto')
    const cleared = patchFeedbackSearchParams(new URLSearchParams('problemCauseSource=auto'), {
      problemCauseSource: '',
    })
    expect(cleared.has('problemCauseSource')).toBe(false)
  })

  it('buildFeedbacksUrl serializes problemCauseSource', () => {
    expect(buildFeedbacksUrl({ problemCauseSource: 'manual' })).toBe(
      '/feedbacks?problemCauseSource=manual',
    )
  })
})
