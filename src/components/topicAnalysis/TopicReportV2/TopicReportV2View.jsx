import { useMemo } from 'react'
import ConclusionCard from './ConclusionCard.jsx'
import VoiceOfCustomer from './VoiceOfCustomer.jsx'
import CauseAnalysis from './CauseAnalysis.jsx'
import RecommendationsCard from './RecommendationsCard.jsx'
import EvidencePanel from './EvidencePanel.jsx'
import { buildRecommendationsData } from '../../../lib/topicAnalysis/v2/recommendations.js'

/**
 * V2 专题报告容器——五段信息架构（12-05 拍板）：
 * ① 结论（T1 强调卡）② 客户在说什么（原话主菜）③ 为什么发生（机制假说）
 * ④ 建议怎么办（规则对账）⑤ 证据（折叠面板）。
 *
 * 数据完备性兜底：reportV2 缺某章数据 → 该章如实空态（组件内部自兜底），
 * 不造假、不模板句。
 *
 * @param {{
 *   reportV2: {
 *     version: 2,
 *     topic: object,
 *     periodLabel: string,
 *     voice: object,
 *     corpus: 'full' | 'list',
 *     fullRecordCount: number,
 *     conclusion: object,
 *     cause: object,
 *     evidencePanel: object,
 *     deepReadState?: 'applied' | 'failed' | 'unavailable' | 'invalid_output',
 *     deepReadError?: string,
 *   },
 *   actionItems?: object[],
 *   onTicketClick?: (id: string) => void,
 * }} props
 */
export default function TopicReportV2View({ reportV2, actionItems = [], onTicketClick }) {
  const recommendations = useMemo(
    () => buildRecommendationsData({
      topic: reportV2?.topic,
      cause: reportV2?.cause,
      actionItems,
      voice: reportV2?.voice,
    }),
    [reportV2?.topic, reportV2?.cause, actionItems, reportV2?.voice],
  )

  if (!reportV2?.conclusion) {
    return (
      <div className="page-card p-4 text-sm text-ink-500">
        报告数据缺失（未生成或生成中断），请稍后在列表重新触发深读。
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <ConclusionCard conclusion={reportV2.conclusion} spikeMonth={reportV2.evidencePanel?.spikeMonth} periodLabel={reportV2.periodLabel} />
      <VoiceOfCustomer voice={reportV2.voice} onTicketClick={onTicketClick} />
      <CauseAnalysis
        cause={reportV2.cause}
        deepReadState={reportV2.deepReadState}
        deepReadError={reportV2.deepReadError}
        onTicketClick={onTicketClick}
      />
      <RecommendationsCard recommendations={recommendations} onTicketClick={onTicketClick} />
      <EvidencePanel panel={reportV2.evidencePanel} />
    </div>
  )
}
