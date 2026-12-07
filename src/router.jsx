import { createBrowserRouter, Navigate } from 'react-router-dom'

import RequireAuth from './components/auth/RequireAuth.jsx'
import AppShell from './components/AppShell.jsx'
import { InsightsProvider } from './context/InsightsContext.jsx'
import { UserTicketReviewProvider } from './context/UserTicketReviewContext.jsx'
import InsightWorkbench from './pages/InsightWorkbench.jsx'
import PostUseHtmlReport from './pages/PostUseHtmlReport.jsx'
import Feedbacks from './pages/Feedbacks.jsx'
import Themes from './pages/Themes.jsx'
import ImportHub from './pages/ImportHub.jsx'
import Settings from './pages/Settings.jsx'
import TagManagement from './pages/TagManagement.jsx'
import Users from './pages/Users.jsx'
import Actions from './pages/Actions.jsx'
import TopicAnalysis from './pages/TopicAnalysis.jsx'
import TopicReportDetail from './pages/TopicReportDetail.jsx'
import Operations from './pages/Operations.jsx'
import ApiPatrolOverview from './pages/ApiPatrolOverview.jsx'
import ApiPatrolFailures from './pages/ApiPatrolFailures.jsx'
import ApiPatrolDiagnosisGaps from './pages/ApiPatrolDiagnosisGaps.jsx'
import ApiPatrolActionExemptions from './pages/ApiPatrolActionExemptions.jsx'
import CompetitorDirtyData from './pages/CompetitorDirtyData.jsx'
import McpGuide from './pages/McpGuide.jsx'
import Login from './pages/Login.jsx'
import ChangePassword from './pages/ChangePassword.jsx'

/** @type {import('react-router-dom').RouteObject[]} */
const routes = [
  { path: '/login', element: <Login /> },
  { path: '/change-password', element: <ChangePassword /> },
  {
    path: '/',
    element: <RequireAuth />,
    children: [
      {
        // 11-20 拍板：V1 报告路由已下线（不重定向，彻底 404）；唯一入口为 -v2
        path: 'workbench/post-use-report-v2/:month',
        element: (
          <InsightsProvider hydrateTickets={false}>
            <PostUseHtmlReport />
          </InsightsProvider>
        ),
      },
      {
        element: (
          <InsightsProvider>
            <UserTicketReviewProvider>
              <AppShell />
            </UserTicketReviewProvider>
          </InsightsProvider>
        ),
        children: [
          { index: true, element: <Navigate to="/workbench" replace /> },
          { path: 'workbench', element: <InsightWorkbench /> },
          { path: 'workbench/analysis', element: <Themes /> },
          { path: 'dashboard', element: <Navigate to="/workbench" replace /> },
          { path: 'topics', element: <TopicAnalysis /> },
          { path: 'topics/:reportId', element: <TopicReportDetail /> },
          { path: 'feedbacks', element: <Feedbacks /> },
          { path: 'api-patrol/overview', element: <ApiPatrolOverview /> },
          { path: 'api-patrol/failures', element: <ApiPatrolFailures /> },
          { path: 'api-patrol/diagnosis-gaps', element: <ApiPatrolDiagnosisGaps /> },
          { path: 'api-patrol/action-exemptions', element: <ApiPatrolActionExemptions /> },
          { path: 'competitor-dirty', element: <CompetitorDirtyData /> },
          { path: 'actions', element: <Actions /> },
          { path: 'themes', element: <Navigate to="/workbench/analysis" replace /> },
          { path: 'import', element: <ImportHub /> },
          { path: 'settings', element: <Settings /> },
          { path: 'tags', element: <TagManagement /> },
          { path: 'users', element: <Users /> },
          { path: 'operations', element: <Operations /> },
          { path: 'mcp-guide', element: <McpGuide /> },
          { path: '*', element: <Navigate to="/workbench" replace /> },
        ],
      },
    ],
  },
]

export const appRouter = createBrowserRouter(routes)
