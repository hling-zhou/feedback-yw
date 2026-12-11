import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Feedbacks lane-scoped notices', () => {
  const source = readFileSync(resolve(import.meta.dirname, 'Feedbacks.jsx'), 'utf8')

  it('uses the active lane for counts and filtered records', () => {
    expect(source).toContain('isPostUseRatingLibraryRecord')
    expect(source).toContain('isPostUseLane')
    expect(source).toContain('laneVisiblePeriodCount')
    expect(source).toContain("isPostUseLane ? 'post_use_rating' : filters.dataSource || ''")
    expect(source).toContain('matchesCustomerNamesFilter(fb, filters.customerNames)')
  })

  it('keeps ticket quality notices off the post-use lane', () => {
    expect(source).toContain('{!isPostUseLane &&')
    expect(source).toContain('filterFeedbackRecordsForLane(periodFeedbacks, FEEDBACK_LANE_TICKETS)')
    expect(source).toContain('summarizeUnknownJourneyRecords(ticketPeriodFeedbacks)')
    expect(source).toContain('countRecordsNeedingTicketLlmEnrichment(ticketPeriodFeedbacks)')
    expect(source).toContain('countRecordsNeedingJourneyLlmEnrichment(ticketPeriodFeedbacks, settings)')
    expect(source).toContain("downloadUnknownJourneyCsv(ticketPeriodFeedbacks, '未识别旅程样本.csv')")
    expect(source).toContain('scopePostUseRatingRecords(')
    expect(source).toContain('postUseLibraryIds.has(fb.id)')
    expect(source).toContain('isPostUseLane ? postUseAnalysisRecords : periodFeedbacks')
  })

  it('clears filters when switching between ticket and post-use lanes', () => {
    expect(source).toContain('两大类 Tab 筛选相互独立')
    expect(source).toContain('clearAllFeedbackFilters()')
    expect(source).toContain('feedbackFiltersToUrlPatch(cleared)')
  })

  it('wires customer name options into the composite filter', () => {
    expect(source).toContain('const customerNameOptions = useMemo')
    expect(source).toContain('fb.customerName')
    expect(source).toContain('customerNameOptions,')
    expect(source).toContain('ticketIdOptions,')
  })

  it('narrows post-use composite keys and keeps source locked on clear', () => {
    expect(source).toContain('FEEDBACK_POST_USE_COMPOSITE_KEYS')
    expect(source).toContain('FEEDBACK_TICKET_COMPOSITE_KEYS')
    expect(source).toContain('restrictFeedbackFiltersToKeys')
    expect(source).toContain("if (isPostUseLane) next.dataSource = 'post_use_rating'")
    expect(source).toContain('filterOptionRecords')
    expect(source).toContain('libraryFilterOptionRecords')
    expect(source).toContain('listFeedbackLibraryProducts')
    expect(source).toContain('ratingScoreOptions')
    expect(source).toContain('channelOptions')
    expect(source).toContain('matchesCommentKeywordFilter')
    expect(source).toContain('matchesPostUseRatingFilter')
    expect(source).toContain('matchesPostUseChannelFilter')
  })

  it('does not auto-open the drawer from a ticketId query', () => {
    expect(source).not.toContain("searchParams.get('ticketId')")
    expect(source).toContain('selectedTicketIdSet')
    expect(source).toContain('formatClusterTicketSetChipLabel')
  })

  it('keeps product dropdown counts in sync with the post-use quick scope switch', () => {
    // 2026-12-12 联动修正：产品下拉计数源必须经 filterPostUseQuickScopeRecords 收窄，
    // 与表格行过滤（matchesPostUseQuickScopeFilter 分支）同口径——回潮即红。
    expect(source).toContain('filterPostUseQuickScopeRecords(filterOptionRecords, filters.postUseQuickScope)')
    expect(source).toContain('matchesPostUseQuickScopeFilter(fb)')
  })
})
