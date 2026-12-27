import { draw } from './draw'

/* What Vitthas shows. Each thing has one icon, the same on every page. */

/** The service map: one service calls two others. */
export const OverviewIcon = draw({
  solid: 'M1 5.5h5v5H1z',
  line: 'M6 8h2M10.5 3.5H8v9h2.5',
  tone: 'M10 1h5v5h-5zM10 10h5v5h-5z',
})
export const IssueIcon = draw({
  line: 'M5 1.75h6L14.25 5v6L11 14.25H5L1.75 11V5z',
  solid: 'M7 4.5h2v4.25H7zM7 10h2v1.75H7z',
  tone: 'M5 1.75h6L14.25 5v6L11 14.25H5L1.75 11V5z',
})
/** Steps of a trace, as in the logo. */
export const RequestsIcon = draw({
  solid: 'M1 2h9v3H1zM8 11h7v3H8z',
  tone: 'M4 6.5h9v3H4z',
})
/** What comes in and what goes out. */
export const TrafficIcon = draw({
  line: 'M1 4.5h11.5M9.25 1.25L12.5 4.5 9.25 7.75M15 11.5H3.5M6.75 8.25L3.5 11.5l3.25 3.25',
})
/** A stopwatch. */
export const PerformanceIcon = draw({
  line: 'M2.75 4.25h10.5v10H2.75zM8 6.5v3h2.75',
  solid: 'M6 0h4v1.5H8.75V4h-1.5V1.5H6z',
  tone: 'M2.75 4.25h10.5v10H2.75z',
})
/** A compass. */
export const ExploreIcon = draw({
  line: 'M4.75 1.75h6.5l3 3v6.5l-3 3h-6.5l-3-3v-6.5z',
  solid: 'M11.5 4.5L9.25 9.25 4.5 11.5 6.75 6.75z',
  tone: 'M4.75 1.75h6.5l3 3v6.5l-3 3h-6.5l-3-3v-6.5z',
})
/** Lines of text, each with its level in front. */
export const LogsIcon = draw({
  solid: 'M1 2h2.5v3H1zM1 6.5h2.5v3H1zM1 11h2.5v3H1z',
  tone: 'M5 2h10v3H5zM5 6.5h6v3H5zM5 11h8v3H5z',
})
export const MetricsIcon = draw({
  solid: 'M1 1h1.5v12.5H15V15H1z',
  line: 'M4.5 9.75l3-4 3 2.5 4-5.5',
  tone: 'M4.5 9.75l3-4 3 2.5 4-5.5V12h-10z',
})
export const RoutesIcon = draw({
  solid: 'M7 1h2v1.5h2.5L14 4.75 11.5 7H9v1.5H7V7H2.5V2.5H7zM7 13h2v2H7z',
  tone: 'M4.5 8.5h9V13h-9L2 10.75z',
})
export const ErrorIcon = draw({
  line: 'M5 1l2 2M11 1L9 3M4.5 7.75H1.75V5M11.5 7.75h2.75V5M1 10.5h3.5M15 10.5h-3.5M4.5 13H2v2M11.5 13H14v2',
  solid: 'M5.5 2.75h5V5h-5zM4.5 6h7v6.5L10 14H8.75V8h-1.5v6H6l-1.5-1.5z',
})
export const DeployIcon = draw({
  solid: 'M8 .5l3 3.75V11H5V4.25zM7 5.5v2h2v-2z',
  tone: 'M4 7.5v4L1.5 13.5v-3.25zM12 7.5v4l2.5 2v-3.25zM6 12h4l-2 3.75z',
})
/** A pulse. */
export const UptimeIcon = draw({
  line: 'M0 9h3.5L6 3l4 10 2.5-4H16',
})
export const AlertsIcon = draw({
  line: 'M5.75 2.75h4.5L12.25 5v4.25l1.5 2H2.25l1.5-2V5z',
  solid: 'M7.25.5h1.5V2h-1.5zM6 13h4v1.75H6z',
  tone: 'M5.75 2.75h4.5L12.25 5v4.25l1.5 2H2.25l1.5-2V5z',
})
export const ConnectIcon = draw({
  solid: 'M0 7.25h1.5V3h5v1.75H9v2H6.5v2.5H9v2H6.5V13h-5V8.75H0z',
  tone: 'M10.5 3h4v4.25H16v1.5h-1.5V13h-4z',
})
export const DisconnectedIcon = draw({
  solid: 'M0 7.25h1V4h3v1.25h2v1.5H4v2.5h2v1.5H4V12H1V8.75H0z',
  line: 'M8.5 1v2.5M8.5 12.5V15M6 1.25l1 2M11 1.25l-1 2M6 14.75l1-2M11 14.75l-1-2',
  tone: 'M11 4h4v3.25h1v1.5h-1V12h-4z',
})
export const SettingsIcon = draw({
  solid: 'M9 1.25h4v4H9zM3 6h4v4H3zM9 10.75h4v4H9z',
  tone: 'M1 2.5h7V4H1zM14 2.5h1V4h-1zM1 7.25h1v1.5H1zM8 7.25h7v1.5H8zM1 12h7v1.5H1zM14 12h1v1.5h-1z',
})
export const ProjectsIcon = draw({
  solid: 'M1.5 1.5H7V7H1.5zM9 9h5.5v5.5H9z',
  tone: 'M9 1.5h5.5V7H9zM1.5 9H7v5.5H1.5z',
})
/** One project, with its services inside. */
export const ProjectIcon = draw({
  line: 'M1.75 1.75h12.5v12.5H1.75z',
  solid: 'M4 4h3.5v3.5H4z',
  tone: 'M8.5 4H12v3.5H8.5zM4 8.5h8V12H4z',
})
export const SampleIcon = draw({
  line: 'M5 1.75h6M6.25 2v4.5L2 14.25h12L9.75 6.5V2',
  tone: 'M5.25 8.5h5.5l3.25 5.75H2z',
})

/** An app that answers requests. */
export const WebServiceIcon = draw({
  line: 'M1.75 2.25h12.5v5H1.75zM1.75 8.75h12.5v5H1.75zM9 4.75h3M9 11.25h3',
  solid: 'M4 4h1.5v1.5H4zM4 10.5h1.5V12H4z',
  tone: 'M1.75 2.25h12.5v5H1.75zM1.75 8.75h12.5v5H1.75z',
})
/** An app that runs jobs. */
export const WorkerIcon = draw({
  solid:
    'M6.75 1h2.5l.35 2 1.1.5 1.4-1.3 1.7 1.7-1.3 1.4.5 1.1 2 .35v2.5l-2 .35-.5 1.1 1.3 1.4-1.7 1.7-1.4-1.3-1.1.5-.35 2h-2.5L6.4 13l-1.1-.5-1.4 1.3-1.7-1.7 1.3-1.4L3 9.6l-2-.35v-2.5l2-.35.5-1.1-1.3-1.4 1.7-1.7 1.4 1.3 1.1-.5zM6 6v4h4V6z',
  tone: 'M6 6h4v4H6z',
})
/** Nothing came in for a while. */
export const QuietIcon = draw({ line: 'M1.5 6.75h6.25L2 14.25h6.5M10 1.75h4L10.25 6.5h4.25' })

/* The layers of a request */

export const RequestIcon = draw({ line: 'M.5 8h7.75M5 4.5L8.5 8 5 11.5', solid: 'M10.5 2H15v12h-4.5z' })
export const MiddlewareIcon = draw({
  solid: 'M8 .75l7 3.5-7 3.5-7-3.5z',
  tone: 'M1 6.5L8 10l7-3.5v2L8 12 1 8.5zM1 10.25l7 3.5 7-3.5v2l-7 3.5-7-3.5z',
})
export const GuardIcon = draw({
  line: 'M8 1.75l5.75 2V9L8 14.25 2.25 9V3.75z',
  solid: 'M8 1.75v12.5L2.25 9V3.75z',
})
export const PipeIcon = draw({
  solid: 'M4.5 6h7L10 8v4.5L6 15V8z',
  tone: 'M1 1.5h14V3l-1.75 2H2.75L1 3z',
})
export const HandlerIcon = draw({
  line: 'M6 1.75H3.75v4.5L2 8l1.75 1.75v4.5H6M10 1.75h2.25v4.5L14 8l-1.75 1.75v4.5H10',
  solid: 'M7 7h2v2H7z',
})
export const ProviderIcon = draw({
  solid: 'M8 .75l6.5 3L8 6.75l-6.5-3zM1.25 5l6 2.75v7.5l-6-2.75z',
  tone: 'M14.75 5l-6 2.75v7.5l6-2.75z',
})
export const DatabaseIcon = draw({
  solid: 'M3 1h10l2 1.25v1.5L13 5H3L1 3.75v-1.5z',
  tone: 'M1 5.25l2 1.25h10l2-1.25v3.5L13 10H3L1 8.75zM1 10.25l2 1.25h10l2-1.25v3.5L13 15H3l-2-1.25z',
})
export const ExternalIcon = draw({
  solid: 'M1 5h4.5v6H1z',
  line: 'M5.5 8h5M8 5.25L10.75 8 8 10.75',
  tone: 'M12 2h3v12h-3z',
})

/* The kinds of issues. Errors have theirs above. */

export const MoreFailuresIcon = draw({
  line: 'M1.5 1.5l4.5 4.5M6 1.5L1.5 6',
  solid: 'M11.5 1.5H15V15h-3.5z',
  tone: 'M1 11h3.5v4H1zM6.25 8h3.5v7h-3.5z',
})
export const SlowerIcon = draw({
  line: 'M5.5 3.75h5l3.25 3.25v4.5L11 14.25H5L2.25 11.5V7zM8 6v3.75h2.75',
  solid: 'M6 .5h4V2H6z',
  tone: 'M5.5 3.75h5l3.25 3.25v4.5L11 14.25H5L2.25 11.5V7z',
})
export const RepeatedQueryIcon = draw({
  line: 'M10.75.75L13.5 3.5l-2.75 2.75M13 3.5H1.75v4M5.25 15.25L2.5 12.5l2.75-2.75M3 12.5h11.25v-4',
  solid: 'M5 7h6v2H5z',
})
export const SlowDependencyIcon = draw({
  line: 'M2.5 1.75h11M2.5 14.25h11M4.25 1.75V5L8 8l3.75-3V1.75M4.25 14.25V11L8 8l3.75 3v3.25',
  solid: 'M8 9.75l3 2.5v1.5H5v-1.5z',
  tone: 'M4.25 3.5h7.5V5L8 8 4.25 5z',
})

/* Files and people */

export const FileIcon = draw({
  line: 'M2.75 1.75h6.5l4 4v8.5H2.75zM9 2v4h4M6.75 8.25L5.25 10l1.5 1.75M9.25 8.25L10.75 10l-1.5 1.75',
})
export const AiIcon = draw({
  solid: 'M6.5 3l1.6 4.4L12.5 9l-4.4 1.6L6.5 15l-1.6-4.4L.5 9l4.4-1.6z',
  tone: 'M12.5.5l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5L9 4l2.5-1z',
})
/** An AI assistant that reads the data of a project. */
export const AssistantIcon = draw({
  line: 'M1.75 5.25h12.5v9H1.75zM8 5V2.5',
  solid: 'M7 .5h2v2H7zM4.5 8.5h2V11h-2zM9.5 8.5h2V11h-2z',
  tone: 'M1.75 5.25h12.5v9H1.75z',
})
export const AccountIcon = draw({ solid: 'M5.5 1.5h5v5h-5z', tone: 'M1.5 15v-3.75L4 8h8l2.5 3.25V15z' })
export const MembersIcon = draw({
  solid: 'M3.5 2h4.5v4.5H3.5zM.5 14.5v-3.75L2.5 8H9l2 2.75v3.75z',
  tone: 'M9.5 3h4v3.5h-4zM10.5 8h3l2 2.5v4h-3v-4.25z',
})
export const InviteIcon = draw({
  solid: 'M3 2h4.5v4.5H3z',
  line: 'M12.5 3.5v6M9.5 6.5h6',
  tone: 'M0 14.5v-3.75L2 8h6.5l2 2.75v3.75z',
})
export const RemoveMemberIcon = draw({
  solid: 'M3 2h4.5v4.5H3z',
  line: 'M9.5 6.5h6',
  tone: 'M0 14.5v-3.75L2 8h6.5l2 2.75v3.75z',
})
export const KeyIcon = draw({
  line: 'M1.75 4.25h6.5v7.5h-6.5zM8.25 8h7M14.25 8v3.5M11.25 8v2.75',
  tone: 'M1.75 4.25h6.5v7.5h-6.5z',
})
export const OrganizationIcon = draw({
  solid: 'M2 1h7.5v14H7v-3H4.5v3H2zM4 3.5V5h1.25V3.5zM6.25 3.5V5H7.5V3.5zM4 7v1.5h1.25V7zM6.25 7v1.5H7.5V7z',
  tone: 'M10.5 6H14v9h-3.5z',
})
/** Months that fill up. */
export const UsageIcon = draw({
  solid: 'M1 10h4v5H1zM6 7h4v8H6zM11 4h4v11h-4z',
  tone: 'M1 1h4v8H1zM6 1h4v5H6zM11 1h4v2h-4z',
})
/** Drives on top of each other, the lowest one full. */
export const StorageIcon = draw({
  line: 'M1.75 1.75h12.5v3.5H1.75zM1.75 6.25h12.5v3.5H1.75z',
  solid: 'M1 11h14v4H1z',
  tone: 'M1.75 1.75h12.5v3.5H1.75zM1.75 6.25h12.5v3.5H1.75z',
})
export const EmailIcon = draw({
  line: 'M1.25 2.75h13.5v10.5H1.25zM1.5 3.25L8 8.75l6.5-5.5',
  tone: 'M1.25 2.75h13.5v10.5H1.25z',
})
export const TransferIcon = draw({
  line: 'M4.5 14.5V2M1.25 5.25L4.5 2l3.25 3.25M11.5 1.5V14M8.25 10.75L11.5 14l3.25-3.25',
  tone: 'M3 6h3v8.5H3zM10 1.5h3V10h-3z',
})
export const WebhookIcon = draw({
  solid: 'M5.75 1h4.5v4.5h-4.5z',
  line: 'M7 5.5L4 10.5M9 5.5l3 5M5.5 12.75h5',
  tone: 'M1 10.5h4.5V15H1zM10.5 10.5H15V15h-4.5z',
})
