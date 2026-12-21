import { describe, expect, it } from 'vitest'
import { buildPostUseCallbackNonTenRecords, buildPostUseCallbackRecommendations } from './callbackRecommendations.js'
import { buildPostUseStoryModel, listExperienceStatusProducts } from './storyModel.js'

const records = Array.from({ length: 10 }, (_, index) => ({
  id: `r${index}`,
  dataSourceType: 'post_use_rating',
  productName: '弹性公网IP',
  ratingScore: index < 4 ? 8 : 10,
  channel: 'sms',
  importMonth: '2026-06',
  rawText: index < 4 ? '功能有缺失' : '',
  customerName: `客户${index}`,
}))

describe('post-use story model', () => {
  it('builds the fixed narrative hierarchy from one model', () => {
    const model = buildPostUseStoryModel({
      records,
      allRecords: records,
      visits: [{ id: 'v1', importMonth: '2026-06', productName: '弹性公网IP', userInfo: '客户0', feedbackSummary: '功能有缺失', internalConclusion: '需求接纳' }],
      productNames: ['弹性公网IP'],
      focusNames: ['弹性公网IP'],
      actions: [],
      period: { id: 'period:month:2026-06', label: '2026年6月', endDate: '2026-06-30', granularity: 'month', anchorYear: 2026 },
    })

    // 2026-12-19 设计 §3.5：故事模型不再计算、不再返回建议回访清单（清单唯一来源 = buildPostUseCallbackLists）
    expect(Object.keys(model)).toEqual([
      'scope', 'conclusions', 'metrics', 'productOverview', 'trendsAndChanges',
      'drivers', 'actionsAndRecovery', 'quality', 'scoredRows', 'insightBundle',
    ])
    // 回潮守卫：这两个字段不得重新出现在故事模型返回值里
    expect(model).not.toHaveProperty('callbackRecommendations')
    expect(model).not.toHaveProperty('callbackNonTenRecords')
    expect(model.conclusions.map((item) => item.key)).toEqual(['overall', 'risk', 'change', 'action'])
    expect(model.productOverview[0]).toMatchObject({
      productName: '弹性公网IP',
      sampleSize: 10,
      avgScore: 9.2,
      nonTenCount: 4,
      visitEvidenceCount: 1,
      state: '重点改善',
    })
    expect(model.metrics.external.yunwang.avgScore).toBe(9.2)
    expect(model.metrics.monthlyScoreTable[0]).toMatchObject({
      productName: '弹性公网IP',
      sampleSize: 10,
      avgScore: 9.2,
    })
    expect(model.scope.productCount).toBe(1)
    expect(model.metrics.nonTenDistributionProducts).toEqual(['弹性公网IP'])
    expect(model.metrics.scoreDistribution['弹性公网IP'].sampleSize).toBe(10)
    expect(model.drivers.needs[0].visitEvidenceCount).toBe(1)
  })

  it('compares experience score with the previous period and lists products below 9 or callback baseline', () => {
    const may = Array.from({ length: 10 }, (_, index) => ({
      id: `may-${index}`,
      dataSourceType: 'post_use_rating',
      productName: '弹性公网IP',
      ratingScore: 8,
      channel: 'sms',
      importMonth: '2026-05',
    }))
    const juneExperience = Array.from({ length: 10 }, (_, index) => ({
      id: `june-exp-${index}`,
      dataSourceType: 'post_use_rating',
      productName: '弹性公网IP',
      ratingScore: 9.2,
      channel: 'sms',
      importMonth: '2026-06',
    }))
    const juneLow = Array.from({ length: 10 }, (_, index) => ({
      id: `june-low-${index}`,
      dataSourceType: 'post_use_rating',
      productName: '云电脑',
      ratingScore: 8,
      channel: 'sms',
      importMonth: '2026-06',
    }))
    const juneCallback = Array.from({ length: 10 }, (_, index) => ({
      id: `june-cb-${index}`,
      dataSourceType: 'post_use_rating',
      productName: '云电脑',
      ratingScore: index < 8 ? 10 : 6,
      channel: 'callback',
      importMonth: '2026-06',
    }))
    const model = buildPostUseStoryModel({
      records: [...juneExperience, ...juneLow, ...juneCallback],
      allRecords: [...may, ...juneExperience, ...juneLow, ...juneCallback],
      productNames: ['弹性公网IP', '云电脑'],
      period: {
        id: 'period:month:2026-06',
        label: '2026年6月',
        granularity: 'month',
        anchorYear: 2026,
        anchorMonth: 6,
        startDate: '2026-06-01',
        endDate: '2026-06-30',
      },
    })

    expect(model.metrics.previousDepartmentScore).toMatchObject({
      avgScore: 8,
      totalSample: 10,
      momPrefix: '较上月',
    })
    expect(model.metrics.previousDepartmentSatisfaction).toMatchObject({
      rate: null,
      totalSample: 0,
      momPrefix: '较上月',
    })
    expect(listExperienceStatusProducts(model.productOverview)).toEqual({
      belowNineNames: ['云电脑'],
      callbackUnqualifiedNames: ['云电脑'],
    })
  })

  it('keeps visit evidence out of score and priority calculations', () => {
    const withoutVisits = buildPostUseStoryModel({ records, allRecords: records, productNames: ['弹性公网IP'] })
    const withVisits = buildPostUseStoryModel({
      records,
      allRecords: records,
      productNames: ['弹性公网IP'],
      visits: [{ id: 'v1', productName: '弹性公网IP', feedbackSummary: '功能有缺失' }],
    })
    expect(withVisits.metrics.internalExperience).toEqual(withoutVisits.metrics.internalExperience)
    expect(withVisits.drivers.needs[0].priorityScore).toBe(withoutVisits.drivers.needs[0].priorityScore)
    expect(withVisits.drivers.needs[0].visitEvidenceCount).toBe(1)
  })

  it('surfaces small-sample extreme low scores as critical in overview and actions', () => {
    const smallSampleRecords = [
      {
        id: 'r-low',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 3,
        channel: 'sms',
        importMonth: '2026-06',
        rawText: '配置复杂难以上手',
        customerName: '客户A',
      },
      {
        id: 'r-ok1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 10,
        channel: 'sms',
        importMonth: '2026-06',
        rawText: '',
        customerName: '客户B',
      },
      {
        id: 'r-ok2',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 10,
        channel: 'sms',
        importMonth: '2026-06',
        rawText: '',
        customerName: '客户C',
      },
    ]
    const model = buildPostUseStoryModel({
      records: smallSampleRecords,
      allRecords: smallSampleRecords,
      productNames: ['弹性公网IP'],
    })
    expect(model.productOverview[0]).toMatchObject({
      sampleSize: 3,
      minScore: 3,
      hasCriticalLowScore: true,
      state: '重点改善',
      stateCode: 'critical',
    })
    expect(model.actionsAndRecovery.triggerGroups[0]).toMatchObject({
      productName: '弹性公网IP',
      priority: 'P0',
    })
    expect(model.actionsAndRecovery.triggerGroups[0].criticalLowScoreSignal?.type).toBe(
      'experience_critical_low_score',
    )
  })

  it('reports unclassified needs as quality evidence without creating insights or actions', () => {
    const unclassifiedRecords = records.map((record, index) => index === 0
      ? { ...record, rawText: '希望可以一键完成整个配置流程' }
      : record)
    const model = buildPostUseStoryModel({
      records: unclassifiedRecords,
      allRecords: unclassifiedRecords,
      productNames: ['弹性公网IP'],
    })
    expect(model.drivers.unclassifiedNeeds).toHaveLength(1)
    expect(model.drivers.needs.some((need) => need.need === '待归类需求')).toBe(false)
    expect(model.trendsAndChanges.changes.some((change) => change.issue === '待归类需求')).toBe(false)
    expect(model.actionsAndRecovery.rows.some((action) => action.title.includes('待归类需求'))).toBe(false)
    expect(model.quality.counts.unclassifiedNeed).toBe(1)
    expect(model.quality.anomalies).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'unclassified_need', productName: '弹性公网IP' }),
    ]))
  })

  it('only keeps post-use action items in actions and recovery modules', () => {
    const model = buildPostUseStoryModel({
      records,
      allRecords: records,
      productNames: ['弹性公网IP'],
      actions: [
        {
          id: 'a-post-use',
          productName: '弹性公网IP',
          content: '用后即评举措',
          status: 'completed',
          linkedDataSources: ['post_use_rating'],
          triggerMetric: { period: '2026-05', value: 8.2, baseline: 9, unit: '分' },
        },
        {
          id: 'a-complaint',
          productName: '弹性公网IP',
          content: '投诉举措',
          status: 'completed',
          linkedDataSources: ['complaint_ticket'],
          triggerMetric: { period: '2026-05', value: 8.2, baseline: 9, unit: '分' },
        },
      ],
      period: { id: 'period:month:2026-06', label: '2026年6月', endDate: '2026-06-30', granularity: 'month', anchorYear: 2026 },
    })

    expect(model.actionsAndRecovery.rows.map((item) => item.id)).toContain('a-post-use')
    expect(model.actionsAndRecovery.rows.map((item) => item.id)).not.toContain('a-complaint')
    expect(model.actionsAndRecovery.recoveryRows.map((item) => item.id)).toEqual(['a-post-use'])
  })

  it('keeps theme recommendations in action rows and product warnings in trigger groups', () => {
    const model = buildPostUseStoryModel({
      records: [
        {
          id: 'r1',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 8,
          channel: 'sms',
          importMonth: '2026-06',
          rawText: '功能有缺失',
          customerName: '客户A',
        },
        {
          id: 'r2',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 6,
          channel: 'callback',
          importMonth: '2026-06',
          lowScoreReason: '流程复杂',
          rawText: '功能有缺失',
          customerName: '客户B',
        },
      ],
      allRecords: [],
      productNames: ['弹性公网IP'],
    })
    expect(model.actionsAndRecovery.rows.every((row) => row.signal?.type === 'aggregated_need' || !row.signal)).toBe(true)
    expect(model.actionsAndRecovery.triggerGroups.some((item) => item.callbackNonTenCount > 0)).toBe(true)
  })

  it('builds callback recommendations for key or high-frequency console low-score customers', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'r1',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 6,
          channel: 'console',
          importMonth: '2026-06',
          commentText: '控制台原话1',
          rawText: '控制台原话1',
          lowScoreReason: '功能有缺失',
          feedbackReasonTexts: ['满意原因A', '建议A'],
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-03T10:00:00.000Z',
          surveyName: '旧问卷',
          touchpointPageName: '旧页面',
        },
        {
          id: 'r2',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 5,
          channel: 'console',
          importMonth: '2026-06',
          commentText: '控制台原话2',
          rawText: '控制台原话2',
          lowScoreReason: '功能有缺失',
          feedbackReasonTexts: ['满意原因B', '建议B'],
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-05T10:00:00.000Z',
          surveyName: '控制台用后即评',
          touchpointPageName: '弹性公网IP详情页',
        },
        {
          id: 'r3',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 4,
          channel: 'console',
          importMonth: '2026-06',
          commentText: '普通客户原话1',
          rawText: '普通客户原话1',
          lowScoreReason: '流程复杂',
          feedbackReasonTexts: ['满意原因C'],
          customerName: '普通客户',
          customerCode: 'C2',
          createdAt: '2026-06-06T10:00:00.000Z',
        },
        {
          id: 'r4',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 5,
          channel: 'console',
          importMonth: '2026-06',
          commentText: '普通客户原话2',
          rawText: '普通客户原话2',
          lowScoreReason: '流程复杂',
          feedbackReasonTexts: ['满意原因D', '建议D'],
          customerName: '普通客户',
          customerCode: 'C2',
          createdAt: '2026-06-07T10:00:00.000Z',
        },
        {
          id: 'r5',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 4,
          channel: 'sms',
          importMonth: '2026-06',
          scene: '移动云产品使用场景',
          commentText: '短信原话并入同一条目',
          rawText: '短信原话并入同一条目',
          customerName: '普通客户',
          customerCode: 'C2',
          createdAt: '2026-06-08T10:00:00.000Z',
        },
        {
          id: 'r6',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          channel: 'option',
          importMonth: '2026-06',
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-09T10:00:00.000Z',
          surveyName: '选项类问卷',
          touchpointPageName: '选项类触点页',
        },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })

    // 2026-12-20 设计 D7 修订：短信与官网是两类独立条目。「普通客户」的官网记录（r3/r4）与短信记录（r5）
    // 不再合并——短信条目键前缀 s:，只含短信记录；官网条目只含官网记录。条目总数由 2 变为 3。
    expect(recommendations).toHaveLength(3)
    const consoleEntry = recommendations.find((entry) => entry.channel === 'console' && entry.customerName === '普通客户')
    const smsEntry = recommendations.find((entry) => entry.channel === 'sms')
    const keyCustomerEntry = recommendations.find((entry) => entry.customerName === '中国铁塔某省公司')
    expect(consoleEntry).toMatchObject({
      customerName: '普通客户',
      productName: '弹性公网IP',
      channel: 'console',
      itemKey: 'q:C2:弹性公网IP:2026-06',
      lowScoreLt7Count: 2,
      scoreBreakdown: '未填写问卷名*5分*1次；未填写问卷名*4分*1次',
      quoteCount: 2,
      reasonCount: 2,
      triggerType: '高频低分客户；负面反馈',
      completed: false,
      isKeyCustomer: false,
      // 高频低分按「客户 × 月份」跨渠道合计：官网 2 条 + 短信 1 条 = 3 ≥ 2
      isHighFrequency: true,
      scenes: [],
    })
    // 官网条目不再含任何短信内容
    expect(consoleEntry.evidenceRecordIds).toEqual(['r3', 'r4'])
    expect(consoleEntry.quotes).toEqual(['普通客户原话2', '普通客户原话1'])
    expect(consoleEntry.channels).toEqual(['官网评分类'])
    expect(consoleEntry.feedbackReasonSummary).toContain('满意原因C（1）')

    // 短信条目：独立一条，只含 r5
    expect(smsEntry).toMatchObject({
      customerName: '普通客户',
      productName: '弹性公网IP',
      channel: 'sms',
      itemKey: 's:C2:弹性公网IP:2026-06',
      lowScoreLt7Count: 1,
      scoreBreakdown: '短信·移动云产品使用场景*4分*1次',
      quoteCount: 1,
      // r5 的 commentText 被 recordHasNegativeFeedback 判为负面表述（既有判负逻辑），所以带「负面反馈」标记
      triggerType: '高频低分客户；负面反馈',
      isHighFrequency: true,
      scenes: ['移动云产品使用场景'],
      feedbackReasonSummary: '短信原话并入同一条目（1）',
    })
    expect(smsEntry.evidenceRecordIds).toEqual(['r5'])
    expect(smsEntry.channels).toEqual(['短信渠道'])
    // 条目不再带 sms* 专属字段
    expect(smsEntry).not.toHaveProperty('smsLowScoreCount')
    expect(consoleEntry).not.toHaveProperty('smsTriggerRecords')

    expect(keyCustomerEntry).toMatchObject({
      customerName: '中国铁塔某省公司',
      productName: '弹性公网IP',
      channel: 'console',
      itemKey: 'q:C1:弹性公网IP:2026-06',
      lowScoreLt7Count: 2,
      scoreBreakdown: '旧问卷*6分*1次；控制台用后即评*5分*1次',
      quoteCount: 2,
      reasonCount: 2,
      triggerType: '重点客户；高频低分客户；负面反馈',
      completed: false,
      isKeyCustomer: true,
      isHighFrequency: true,
    })
    expect(keyCustomerEntry.quotes).toEqual(['控制台原话2', '控制台原话1'])
    expect(keyCustomerEntry.reasons).toEqual(['功能有缺失', '功能有缺失'])
    expect(keyCustomerEntry.feedbackReasons).toEqual(['满意原因B', '建议B', '满意原因A', '建议A'])
    expect(keyCustomerEntry.quoteSummary).toBe('控制台原话2（1）；控制台原话1（1）')
    expect(keyCustomerEntry.reasonSummary).toBe('功能有缺失（2）')
    expect(keyCustomerEntry.feedbackReasonSummary).toBe('满意原因B（1）；建议B（1）；满意原因A（1）；建议A（1）')
    // 2026-12-19 设计 D28：问卷名 / 涉及渠道改取该条目的入选记录（r1、r2），不再按客户 × 产品
    // 拉全部原始记录——r6（选项行，无分数无负面，不入选）的「选项类问卷」不再进入条目
    expect(keyCustomerEntry.latestSurveyName).toBe('控制台用后即评')
    expect(keyCustomerEntry.latestTouchpointPageName).toBe('弹性公网IP详情页')
    expect(keyCustomerEntry.channels).toEqual(['官网评分类'])
    expect(keyCustomerEntry.recommendedReason).toContain('命中重点客户名单')
    expect(keyCustomerEntry.recommendedReason).toContain('同一客户单月低分记录达到2次及以上')
  })

  it('2026-11-06 方案B 崩溃回归：完整构建链的 questionnaire itemKey 必须带月份段（group.importMonths 是 Set）', () => {
    // 背景：questionnaireCallbackItemKey 曾只认 Array.isArray，而主构建链在调用时
    // group.importMonths 是 Set → 月份段永远为空 → 方案B 线上从未生效，跨月串扰复现。
    // 本用例走完整 buildPostUseStoryModel 真实链路锁定（旧代码必红）。
    const mk = (month, score, i) => ({
      id: `r-${month}-${i}`,
      dataSourceType: 'post_use_rating',
      surveyName: '官网问卷',
      channel: 'option',
      customerName: '客户E280',
      customerCode: 'E2802021011318241029',
      productName: '弹性公网IP',
      ratingScore: score,
      importMonth: month,
      feedbackReasonPrimary: '功能有缺失',
      createdAt: `${month}-15T10:00:00.000Z`,
    })
    const mkRecommendations = (records) =>
      buildPostUseCallbackRecommendations(records, null, {
        productNames: ['弹性公网IP'],
      })
    const quarterModel = mkRecommendations([mk('2026-08', 4, 1), mk('2026-08', 5, 2), mk('2026-09', 3, 1), mk('2026-09', 6, 2)])
    const augModel = mkRecommendations([mk('2026-08', 4, 1), mk('2026-08', 5, 2)])
    const sepModel = mkRecommendations([mk('2026-09', 3, 1), mk('2026-09', 6, 2)])

    const q = quarterModel.map((r) => r.itemKey)
    const a = augModel.map((r) => r.itemKey)
    const s = sepModel.map((r) => r.itemKey)
    // 键必须带月份段（Set 形态在主链路被正确消费）；D27 按月分行后两个月各一行、各是单月键
    expect([...q].sort()).toEqual([
      'q:E2802021011318241029:弹性公网IP:2026-08',
      'q:E2802021011318241029:弹性公网IP:2026-09',
    ])
    expect(a).toContain('q:E2802021011318241029:弹性公网IP:2026-08')
    expect(s).toContain('q:E2802021011318241029:弹性公网IP:2026-09')
    // 跨月独立：8 月键 ≠ 9 月键（勾选/归档不再串扰）
    expect(a[0]).not.toBe(s[0])
  })

  it('includes option-channel scores below 7 for yunwang products in callback recommendations', () => {
    const recommendationRecords = [
      {
        id: 'opt-key',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 5,
        channel: 'option',
        importMonth: '2026-06',
        commentText: '选项类原话',
        rawText: '选项类原话',
        feedbackReasonTexts: ['界面不好用', '缺乏操作指引'],
        customerName: '中国铁塔某省公司',
        customerCode: 'C1',
        createdAt: '2026-06-09T10:00:00.000Z',
        surveyName: '选项类问卷',
        touchpointPageName: '选项类触点页',
      },
      {
        id: 'opt-once',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 4,
        channel: 'option',
        importMonth: '2026-06',
        customerName: '普通客户甲',
        customerCode: 'C3',
        createdAt: '2026-06-09T11:00:00.000Z',
      },
      {
        id: 'console-once',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 6,
        channel: 'console',
        importMonth: '2026-06',
        customerName: '普通客户乙',
        customerCode: 'C4',
        createdAt: '2026-06-08T10:00:00.000Z',
      },
      {
        id: 'opt-hf',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 3,
        channel: 'option',
        importMonth: '2026-06',
        customerName: '普通客户乙',
        customerCode: 'C4',
        createdAt: '2026-06-09T12:00:00.000Z',
      },
    ]
    const model = buildPostUseStoryModel({
      records: recommendationRecords,
      allRecords: [],
      productNames: ['弹性公网IP'],
      settings: { postUseKeyCustomers: ['中国铁塔'] },
    })
    const recommendations = buildPostUseCallbackRecommendations(
      recommendationRecords,
      ['中国铁塔'],
      { productNames: ['弹性公网IP'] },
    )

    // 2026-12-19 设计 D34（入选规则简化）：单次低分即入选——opt-once（普通客户甲，4 分 1 次）由「不入选」改为入选
    expect(recommendations.map((item) => item.customerName)).toEqual([
      '普通客户乙',
      '中国铁塔某省公司',
      '普通客户甲',
    ])
    expect(recommendations[0]).toMatchObject({
      customerName: '普通客户乙',
      lowScoreLt7Count: 2,
      scoreBreakdown: '未填写问卷名*6分*1次；未填写问卷名*3分*1次',
      triggerType: '高频低分客户',
      isHighFrequency: true,
      channels: ['官网评分类', '选项类'],
    })
    expect(recommendations[1]).toMatchObject({
      customerName: '中国铁塔某省公司',
      lowScoreLt7Count: 1,
      scoreBreakdown: '选项类问卷*5分*1次',
      triggerType: '重点客户；负面反馈',
      isKeyCustomer: true,
      channels: ['选项类'],
      latestSurveyName: '选项类问卷',
      latestTouchpointPageName: '选项类触点页',
      feedbackReasonSummary: '界面不好用（1）；缺乏操作指引（1）',
    })
    expect(model.metrics.internalExperience.totalSample).toBe(1)
    expect(model.metrics.internalExperience.avgScore).toBe(6)
  })

  it('uses only the three customer-answer fields for feedback reason summary', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'r1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 4,
        channel: 'console',
        importMonth: '2026-06',
        commentText: '客户原话A',
          rawText: '客户原话A',
          lowScoreReason: '低分原因A',
          feedbackReasonTexts: ['客户回答A', '客户回答B', '客户回答A'],
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-03T10:00:00.000Z',
        },
        {
          id: 'r2',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 5,
          channel: 'console',
          importMonth: '2026-06',
          commentText: '客户原话B',
          rawText: '客户原话B',
          lowScoreReason: '低分原因B',
          feedbackReasonTexts: ['客户回答B'],
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-05T10:00:00.000Z',
        },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })

    expect(recommendations[0].feedbackReasons).toEqual(['客户回答B', '客户回答A', '客户回答B'])
    expect(recommendations[0].feedbackReasonSummary).toBe('客户回答B（2）；客户回答A（1）')
  })

  it('falls back to commentText when feedbackReasonTexts is missing', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'r1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 1,
          channel: 'console',
          importMonth: '2026-06',
          commentText: '完全是垃圾，网都上不了',
          rawText: '完全是垃圾，网都上不了',
          lowScoreReason: '您遇到了哪些问题？（最多选3项）',
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-03T10:00:00.000Z',
        },
        {
          id: 'r2',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 5,
          channel: 'console',
          importMonth: '2026-06',
          commentText: '无/不涉及',
          rawText: '无/不涉及',
          lowScoreReason: '退订原因（最多选3项）',
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-05T10:00:00.000Z',
        },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })

    expect(recommendations[0].feedbackReasons).toEqual(['无/不涉及', '完全是垃圾，网都上不了'])
    expect(recommendations[0].feedbackReasonSummary).toBe(
      '无/不涉及（1）；完全是垃圾，网都上不了（1）',
    )
  })

  it('includes a 10-score ordinary customer when feedback reason is substantive', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'n1',
        dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 10,
          channel: 'console',
          importMonth: '2026-06',
          feedbackReasonTexts: ['功能有缺失'],
          customerName: '普通客户丙',
          customerCode: 'C9',
          createdAt: '2026-06-10T10:00:00.000Z',
        },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })

    expect(recommendations).toHaveLength(1)
    expect(recommendations[0]).toMatchObject({
      customerName: '普通客户丙',
      triggerType: '负面反馈',
      lowScoreLt7Count: 0,
      scoreBreakdown: '',
      isNegativeFeedback: true,
      isKeyCustomer: false,
      isHighFrequency: false,
      feedbackReasonSummary: '功能有缺失（1）',
    })
    expect(recommendations[0].recommendedReason).toContain('反馈原因含负面表述')
    expect(recommendations[0].recommendedReason).toContain('功能有缺失（1）')
  })

  it('includes option-channel negative reasons even without a numeric score', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'opt-neg',
        dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          channel: 'option',
          importMonth: '2026-06',
          feedbackReasonTexts: ['界面不好用'],
          customerName: '普通客户戊',
          customerCode: 'C12',
        },
    ], undefined, { productNames: ['弹性公网IP'] })

    expect(recommendations).toHaveLength(1)
    expect(recommendations[0]).toMatchObject({
      customerName: '普通客户戊',
      triggerType: '负面反馈',
      lowScoreLt7Count: 0,
      isNegativeFeedback: true,
    })
  })

  it('excludes a 10-score record whose only reason is a placeholder', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'p1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 10,
          channel: 'console',
          importMonth: '2026-06',
          feedbackReasonTexts: ['无/不涉及'],
          customerName: '普通客户丁',
          customerCode: 'C10',
        },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })

    expect(recommendations).toEqual([])
  })

  it('still includes low-score key or high-frequency customers with only placeholder reasons', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'l1',
        dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 5,
          channel: 'console',
          importMonth: '2026-06',
          feedbackReasonTexts: ['无/不涉及'],
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-01T10:00:00.000Z',
        },
        {
          id: 'l2',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 4,
          channel: 'console',
          importMonth: '2026-06',
          feedbackReasonTexts: ['业务使用完毕'],
          customerName: '普通高频',
          customerCode: 'C11',
          createdAt: '2026-06-02T10:00:00.000Z',
        },
        {
          id: 'l3',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 3,
          channel: 'console',
          importMonth: '2026-06',
          feedbackReasonTexts: ['其他'],
          customerName: '普通高频',
          customerCode: 'C11',
          createdAt: '2026-06-03T10:00:00.000Z',
        },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })

    expect(recommendations.map((item) => item.customerName)).toEqual([
      '普通高频',
      '中国铁塔某省公司',
    ])
    expect(recommendations[0]).toMatchObject({
      triggerType: '高频低分客户',
      lowScoreLt7Count: 2,
      isNegativeFeedback: false,
    })
    expect(recommendations[1]).toMatchObject({
      triggerType: '重点客户',
      lowScoreLt7Count: 1,
      isNegativeFeedback: false,
    })
  })

  it('merges a low-score hit and a high-score negative hit for the same customer and product', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'm1',
        dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 5,
          channel: 'console',
          importMonth: '2026-06',
          feedbackReasonTexts: ['无/不涉及'],
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-01T10:00:00.000Z',
          surveyName: '旧问卷',
        },
        {
          id: 'm2',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 9,
          channel: 'console',
          importMonth: '2026-06',
          feedbackReasonTexts: ['功能有缺失'],
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-02T10:00:00.000Z',
          surveyName: '控制台用后即评',
        },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })

    expect(recommendations).toHaveLength(1)
    expect(recommendations[0]).toMatchObject({
      lowScoreLt7Count: 1,
      scoreBreakdown: '旧问卷*5分*1次',
      triggerType: '重点客户；负面反馈',
      isKeyCustomer: true,
      isNegativeFeedback: true,
    })
    expect(recommendations[0].feedbackReasons).toEqual(['功能有缺失', '无/不涉及'])
    expect(recommendations[0].recommendedReason).toContain('1 次7分以下反馈')
    expect(recommendations[0].recommendedReason).toContain('反馈原因含负面表述')
  })

  it('builds callback non-ten trace rows from callback channel records', () => {
    const nonTenRecords = buildPostUseCallbackNonTenRecords([
      {
        id: 'c1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 8,
        channel: 'callback',
        importMonth: '2026-06',
        customerName: '客户A',
        customerCode: 'C1',
        lowScoreReason: '处理周期长',
        originalTicketId: 'T-001',
      },
        {
          id: 'c2',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 10,
          channel: 'callback',
          importMonth: '2026-06',
          customerName: '客户B',
          customerCode: 'C2',
          lowScoreReason: '不应命中',
          originalTicketId: 'T-002',
        },
    ], { productNames: ['弹性公网IP'] })

    expect(nonTenRecords).toEqual([
      expect.objectContaining({
        productName: '弹性公网IP',
        originalTicketId: 'T-001',
        score: 8,
        customerName: '客户A',
        customerCode: 'C1',
        dissatisfactionReason: '处理周期长',
        importMonth: '2026-06',
        customerRequest: '',
        problemCause: '',
        itemKey: 'c:T-001',
      }),
    ])
  })

  it('joins complaint ticket customer request and reviewed root cause onto callback non-ten rows', () => {
    const nonTenRecords = buildPostUseCallbackNonTenRecords([
      {
        id: 'c1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 8,
        channel: 'callback',
        importMonth: '2026-06',
        customerName: '客户A',
        customerCode: 'C1',
        lowScoreReason: '处理周期长',
        originalTicketId: 'T-001',
        followUpTicketId: 'FH-001',
      },
    ], {
      productNames: ['弹性公网IP'],
      ticketRecords: [
        {
          ticketId: 'T-001',
          dataSourceType: 'complaint_ticket',
          customerRequest: '无法绑定弹性公网IP',
          rootCause: '自动抽取不应使用',
          rootCauseReview: '配置入口缺失',
          sourceColumns: { 问题原因: '导入列问题原因' },
        },
      ],
    })

    // 12-19 设计方案 4：回访工单编号（来源列「回访工单编号」）透传到投诉回访清单条目
    expect(nonTenRecords[0]).toMatchObject({
      customerRequest: '无法绑定弹性公网IP',
      problemCause: '配置入口缺失',
      followUpTicketId: 'FH-001',
    })
  })

  it('falls back to imported 问题原因 when the ticket has no manual root-cause review', () => {
    const nonTenRecords = buildPostUseCallbackNonTenRecords([
      {
        id: 'c1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 8,
        channel: 'callback',
        importMonth: '2026-06',
        originalTicketId: 'T-002',
        customerName: '客户B',
        customerCode: 'C2',
        lowScoreReason: '未解决',
      },
    ], {
      productNames: ['弹性公网IP'],
      ticketRecords: [
        {
          ticketId: 'T-002',
          dataSourceType: 'consultation_ticket',
          customerRequest: '咨询带宽扩容',
          rootCause: '自动抽取不应使用',
          sourceColumns: { 问题原因: '导入列问题原因' },
        },
      ],
    })

    expect(nonTenRecords[0]).toMatchObject({
      customerRequest: '咨询带宽扩容',
      problemCause: '导入列问题原因',
    })
  })

  it('keeps callback recommendations downloadable after customer visits are imported', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      {
        id: 'r1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 4,
        channel: 'console',
        importMonth: '2026-06',
        commentText: '控制台原话1',
          rawText: '控制台原话1',
          lowScoreReason: '功能有缺失',
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-03T10:00:00.000Z',
          customerVisit: { visitMonth: '2026-06' },
        },
        {
          id: 'r2',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 5,
          channel: 'console',
          importMonth: '2026-06',
          commentText: '控制台原话2',
          rawText: '控制台原话2',
          lowScoreReason: '功能有缺失',
          customerName: '中国铁塔某省公司',
          customerCode: 'C1',
          createdAt: '2026-06-05T10:00:00.000Z',
        },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })

    expect(recommendations).toHaveLength(1)
    expect(recommendations[0]).toMatchObject({
      customerName: '中国铁塔某省公司',
      productName: '弹性公网IP',
      lowScoreLt7Count: 2,
      completed: true,
    })
  })

  it('computes company mixed metrics from unscoped companyRecords', () => {
    const yunwangRecords = [
      {
        id: 'yw1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 10,
        channel: 'sms',
      },
      {
        id: 'yw2',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 8,
        channel: 'callback',
      },
    ]
    const companyRecords = [
      ...yunwangRecords,
      {
        id: 'c1',
        dataSourceType: 'post_use_rating',
        productName: '云电脑（办公型）',
        ratingScore: 10,
        channel: 'sms',
      },
      {
        id: 'c2',
        dataSourceType: 'post_use_rating',
        productName: '云电脑（信创型）',
        ratingScore: 8,
        channel: 'console',
      },
    ]
    const model = buildPostUseStoryModel({
      records: yunwangRecords,
      allRecords: yunwangRecords,
      companyRecords,
      productNames: ['弹性公网IP'],
    })

    expect(model.metrics.internalExperience.avgScore).toBe(10)
    expect(model.metrics.internalExperience.totalSample).toBe(1)
    expect(model.metrics.external.yunwang.avgScore).toBe(9)
    expect(model.metrics.external.yunwang.totalSample).toBe(2)
    expect(model.metrics.external.company.totalSample).toBe(4)
    expect(model.metrics.external.company.avgScore).toBe(9)
    expect(model.metrics.external.company.productCount).toBe(2)
  })

  it('prefers server company metrics over browser detail records', () => {
    const yunwangRecords = [
      {
        id: 'yw1',
        dataSourceType: 'post_use_rating',
        productName: '弹性公网IP',
        ratingScore: 10,
        channel: 'sms',
      },
    ]
    const model = buildPostUseStoryModel({
      records: yunwangRecords,
      allRecords: yunwangRecords,
      companyRecords: yunwangRecords,
      companyMetrics: { avgScore: 9.79, totalSample: 13567, productCount: 89 },
      productNames: ['弹性公网IP'],
    })
    expect(model.metrics.external.yunwang.totalSample).toBe(1)
    expect(model.metrics.external.company.avgScore).toBe(9.79)
    expect(model.metrics.external.company.totalSample).toBe(13567)
    expect(model.metrics.external.company.productCount).toBe(89)
  })

  it('does not treat yunwang details as company while server company metrics are pending', () => {
    const model = buildPostUseStoryModel({
      records: [
        {
          id: 'yw1',
          dataSourceType: 'post_use_rating',
          productName: '弹性公网IP',
          ratingScore: 10,
          channel: 'sms',
        },
      ],
      productNames: ['弹性公网IP'],
      companyMetricsPending: true,
    })
    expect(model.metrics.external.yunwang.avgScore).toBe(10)
    expect(model.metrics.external.company.avgScore).toBeNull()
    expect(model.metrics.external.company.totalSample).toBe(0)
  })

  // 2026-11-04 需求6 口径修正：低分计数按「客户 × 自然月」跨产品累计；未达标月份不入选。
  // 阈值沿用 ≥2（6b 拍板）；重点客户/负面反馈路径无月门槛（6c 拍板）。
  it('需求6-①：同客户同月跨产品低分2次 → 入选（月计数跨产品合并）', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      { id: 'm1', dataSourceType: 'post_use_rating', productName: '弹性公网IP', ratingScore: 5, channel: 'console', importMonth: '2026-07', customerName: '跨产品客户', customerCode: 'X1', createdAt: '2026-07-01T10:00:00.000Z' },
      { id: 'm2', dataSourceType: 'post_use_rating', productName: '共享带宽', ratingScore: 4, channel: 'console', importMonth: '2026-07', customerName: '跨产品客户', customerCode: 'X1', createdAt: '2026-07-02T10:00:00.000Z' },
    ], undefined, { productNames: ['弹性公网IP', '共享带宽'] })
    expect(recommendations).toHaveLength(2)
    expect(recommendations.every((item) => item.customerName === '跨产品客户')).toBe(true)
    expect(recommendations.every((item) => item.isHighFrequency)).toBe(true)
  })

  it('需求6-②：同客户7月1次+8月1次 → 两行各入选（D34 低分即入选 + D27 按月分行；旧口径两月都不入选）', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      { id: 'n1', dataSourceType: 'post_use_rating', productName: '弹性公网IP', ratingScore: 5, channel: 'console', importMonth: '2026-07', customerName: '跨月散点客户', customerCode: 'X2', createdAt: '2026-07-01T10:00:00.000Z' },
      { id: 'n2', dataSourceType: 'post_use_rating', productName: '弹性公网IP', ratingScore: 4, channel: 'console', importMonth: '2026-08', customerName: '跨月散点客户', customerCode: 'X2', createdAt: '2026-08-01T10:00:00.000Z' },
    ], undefined, { productNames: ['弹性公网IP'] })
    expect(recommendations.map((item) => item.itemKey).sort()).toEqual([
      'q:X2:弹性公网IP:2026-07',
      'q:X2:弹性公网IP:2026-08',
    ])
    // 两个月的低分各自计数，不跨月合并成「高频」
    expect(recommendations.every((item) => !item.isHighFrequency)).toBe(true)
  })

  it('需求6-③：同客户7月3次+8月1次 → 两行；7月行低分3次带高频标记，8月行1次不带（D27 按月分行）', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      { id: 'p1', dataSourceType: 'post_use_rating', productName: '弹性公网IP', ratingScore: 3, channel: 'console', importMonth: '2026-07', customerName: '跨月集中客户', customerCode: 'X3', createdAt: '2026-07-01T10:00:00.000Z' },
      { id: 'p2', dataSourceType: 'post_use_rating', productName: '弹性公网IP', ratingScore: 2, channel: 'console', importMonth: '2026-07', customerName: '跨月集中客户', customerCode: 'X3', createdAt: '2026-07-02T10:00:00.000Z' },
      { id: 'p3', dataSourceType: 'post_use_rating', productName: '弹性公网IP', ratingScore: 1, channel: 'console', importMonth: '2026-07', customerName: '跨月集中客户', customerCode: 'X3', createdAt: '2026-07-03T10:00:00.000Z' },
      { id: 'p4', dataSourceType: 'post_use_rating', productName: '弹性公网IP', ratingScore: 6, channel: 'console', importMonth: '2026-08', customerName: '跨月集中客户', customerCode: 'X3', createdAt: '2026-08-01T10:00:00.000Z' },
    ], undefined, { productNames: ['弹性公网IP'] })
    expect(recommendations).toHaveLength(2)
    const july = recommendations.find((item) => item.importMonths[0] === '2026-07')
    const aug = recommendations.find((item) => item.importMonths[0] === '2026-08')
    expect(july).toMatchObject({ lowScoreLt7Count: 3, importMonths: ['2026-07'], isHighFrequency: true })
    expect(aug).toMatchObject({ lowScoreLt7Count: 1, importMonths: ['2026-08'], isHighFrequency: false })
  })

  it('需求6-④：重点客户单次低分 → 仍入选（重点路径无月门槛，回归保护）', () => {
    const recommendations = buildPostUseCallbackRecommendations([
      { id: 'k1', dataSourceType: 'post_use_rating', productName: '弹性公网IP', ratingScore: 5, channel: 'console', importMonth: '2026-07', customerName: '中国铁塔某省公司', customerCode: 'K1', createdAt: '2026-07-01T10:00:00.000Z' },
    ], ['中国铁塔'], { productNames: ['弹性公网IP'] })
    expect(recommendations).toHaveLength(1)
    expect(recommendations[0].isKeyCustomer).toBe(true)
    expect(recommendations[0].isHighFrequency).toBe(false)
  })
})
