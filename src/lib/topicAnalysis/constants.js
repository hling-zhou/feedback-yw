export const TOPIC_ANALYSIS_DEMO = true
export const TOPIC_ANALYSIS_DEMO_LABEL = 'Beta 版'
export const TOPIC_ANALYSIS_DEMO_NOTE =
  '专题分析目前为 Beta 版本。系统推荐默认看近 6 个月（近期 3 个月 vs 更早 3 个月）投诉/咨询/用后即评，且只纳入「产品与规格」中至少开启一项分析的产品；用后即评 10 分且无负面反馈的记录跳过（也不计入数据来源统计），10 分但有负面反馈的仍纳入——推荐与自定义专题同套此判据。只有新建专题时才指定周期。本地补充材料（Markdown / Word / PDF / Excel）可在报告详情中提供。客户身份按名称或编码精确匹配。'

export const META_KEY_TOPIC_ANALYSIS_RUNS = 'topic_analysis_runs_v1'
export const META_KEY_TOPIC_ANALYSIS_REPORTS = 'topic_analysis_reports_v1'
export const META_KEY_TOPIC_ANALYSIS_RECOMMEND_CACHE = 'topic_analysis_recommend_cache_v1'
/** 打分 / 占位 / 二级旅程 / Top20 / 满分过滤改版后 bump；3 起缓存键只含截止月，不再跟 recordsRevision；5 = 12-05 语义聚题重设计（LLM 专题定义权 + 召回池/复算/组装三段） */
// 12-06 bump 6：聚题召回池改全量池等比配额（旧缓存「前 15 池」形态自动失效）
// 12-06 bump 6→7：聚题上限 25 题 + 客户卡限 5 进池 + 面板 30——旧缓存自动失效重算
export const TOPIC_RECOMMEND_CACHE_VERSION = 7

/** @typedef {'customer' | 'product_issue' | 'common_issue'} TopicType */

export const TOPIC_TYPES = /** @type {const} */ (['customer', 'product_issue', 'common_issue'])

/** @type {Record<TopicType, string>} */
export const TOPIC_TYPE_LABELS = {
  customer: '客户专题',
  product_issue: '产品问题专题',
  common_issue: '共性问题专题',
}

/** 12-06 拍板：面板上限 20→30（LLM 聚题 25 题 + 规则卡补位 ≤5） */
export const MAX_TOPIC_RECOMMENDATIONS = 30
export const MAX_TOPIC_RECOMMEND_CANDIDATES = 30

/** @typedef {'chronic' | 'worsening' | 'emerging' | 'cross_product' | 'customer_persistent' | 'key_customer' | 'cross_source' | 'high_severity' | 'unresolved'} TopicScenario */

/** @type {Record<TopicScenario, string>} */
export const TOPIC_SCENARIO_LABELS = {
  chronic: '长期未解',
  worsening: '近期加重',
  emerging: '新出现',
  cross_product: '跨产品共性',
  customer_persistent: '客户持续负面',
  key_customer: '高价值客户',
  cross_source: '跨来源共振',
  high_severity: '强负向/加急',
  unresolved: '未闭环',
}
export const MAX_TOPIC_QUOTES = 8
export const MAX_TOPIC_SOURCES = 40
export const MAX_SAVED_TOPIC_RUNS = 12
export const MAX_EVIDENCE_SCAN = 400
export const MAX_SUPPLEMENT_TEXT = 12000

export const TOPIC_ORIGIN_LABELS = {
  recommended: '系统推荐',
  custom: '用户新建',
}

/** @typedef {'generating' | 'ready' | 'failed'} TopicReportStatus */

export const TOPIC_REPORT_STATUS_LABELS = {
  generating: '生成中',
  ready: '已生成',
  failed: '生成失败',
}

export function topicReportStatus(report) {
  return report?.status || 'ready'
}

export const SUPPLEMENT_ACCEPT = '.md,.markdown,.txt,.docx,.pdf,.xlsx,.xls'

/**
 * 专题分析数据来源标签：用后即评显示为「用后即评（不含满分好评）」，
 * 与推荐范围过滤逻辑（10 分且无负面反馈才跳过）保持口径一致。
 */
export const TOPIC_SOURCE_LABELS = {
  complaint_ticket: '投诉工单',
  consultation_ticket: '咨询工单',
  post_use_rating: '用后即评（不含满分好评）',
  user_survey: '用户调研',
  other: '其他',
}
