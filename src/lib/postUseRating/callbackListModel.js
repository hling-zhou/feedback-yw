import { buildPostUseCallbackRecommendations, buildPostUseCallbackNonTenRecords } from './callbackRecommendations.js'

/**
 * 「建议回访/溯源清单」的唯一数据入口（2026-11-21 平铺需求；2026-12-19 设计 §3.5 起为唯一来源）。
 *
 * 清单 tab 直调本函数。工作台故事模型（buildPostUseStoryModel）自 2026-12-19 起不再计算、也不再
 * 返回建议回访清单（callbackRecommendations / callbackNonTenRecords 两个字段已移除）——
 * 改动下层两个 build 函数的返回形态 = 改契约，必跑 callbackListModel.test.js 与
 * callbackRecommendations.test.js。
 *
 * 与弹窗的差异（显式声明）：产品筛选语义 = 先切 records 再 build（弹窗同款），
 * 即产品下拉改变的是进入构建的评价记录范围，不是对清单行做后过滤。
 *
 * @param {{
 *   records: import('../types.js').FeedbackRecord[],
 *   productNames?: string[],
 *   keyCustomers?: string[],
 *   ticketRecords?: import('../types.js').FeedbackRecord[],
 * }} input
 * @returns {{
 *   recommendations: ReturnType<typeof buildPostUseCallbackRecommendations>,
 *   nonTenRecords: ReturnType<typeof buildPostUseCallbackNonTenRecords>,
 *   smsEntries: ReturnType<typeof buildPostUseCallbackRecommendations>,
 * }}
 */
export function buildPostUseCallbackLists({ records, productNames, keyCustomers = [], ticketRecords = [] }) {
  const nonTenRecords = buildPostUseCallbackNonTenRecords(records, {
    productNames,
    ticketRecords,
  })
  // 2026-12-20 设计 D7 修订：短信与官网是两类独立条目（构建函数按渠道分组，键前缀 s: / q:）。
  // recommendations = 官网问卷类（channel 'console'），smsEntries = 短信渠道（channel 'sms'），
  // 两者不重叠。发送/存档时的合并见 callbackFollowupTables.mergeFollowupEntries。
  const allEntries = buildPostUseCallbackRecommendations(records, keyCustomers, {
    productNames,
  })
  const recommendations = allEntries.filter((entry) => entry.channel !== 'sms')
  const smsEntries = allEntries.filter((entry) => entry.channel === 'sms')
  return { recommendations, nonTenRecords, smsEntries }
}
