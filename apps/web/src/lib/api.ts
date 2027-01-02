import { treaty } from '@elysia/eden'
import { createIsomorphicFn } from '@tanstack/react-start'
import { appendResponseHeader, getRequestHeader } from '@tanstack/react-start/server'
import {
  type AcceptInvitationInput,
  type AlertCondition,
  type AlertInput,
  type AssistantAnswerInput,
  type BreakdownMeasure,
  type ChangePasswordInput,
  type ChatSubject,
  type CreateApiKeyInput,
  type CreateProjectInput,
  type DestinationInput,
  type Dimension,
  type EmailSettings,
  type ExportInput,
  type ForgotPasswordInput,
  type HealthCheckSettings,
  type InviteInput,
  type IssueStatus,
  type LogFilter,
  type MoveProjectInput,
  type OrganizationInput,
  type OrganizationRole,
  type ProfileInput,
  type Range,
  type RenameProjectInput,
  type RequestFilter,
  type ResetPasswordInput,
  type Retention,
  type RoutesQuery,
  type SamplingPolicy,
  type SaveAiSettingInput,
  type ShareInput,
  type SignInInput,
  SignUpCodeSchema,
  type SignUpInput,
  type UpdateAssistantInput,
  type UptimeCheckInput,
  type UsageLimit,
} from '@vittas/contracts'
import { app } from '~/server'
import type { App } from '~/server/app'
import { ApiError } from './api-error'
import type { IssuesSearch, LogsSearch, Part, RequestsSearch, Scope } from './search'

/*
 * The only place where the UI talks to data. Rendering on the server calls the app in memory, the browser goes over HTTP.
 * Text that looks like a date must stay text, so parseDate is off.
 */
const client = createIsomorphicFn()
  .server(() => {
    // The API needs to know who is asking and from which address, as when the browser calls it directly
    const headers = { cookie: getRequestHeader('cookie') ?? '', host: getRequestHeader('host') ?? '' }
    // An answer can make the session longer, but only the answer with the page reaches the browser
    const onResponse = (response: Response) => {
      for (const cookie of response.headers.getSetCookie()) appendResponseHeader('set-cookie', cookie)
    }
    return treaty(app, { parseDate: false, headers, onResponse }).api
  })
  .client(() => treaty<App>(window.location.origin, { parseDate: false }).api)

type Reply<T> = { data: T; error: null } | { data: null; error: { status: unknown; value: unknown } }

async function read<T>(reply: Promise<Reply<T>>): Promise<T> {
  const { data, error } = await reply
  if (!error) return data as T
  const { detail } = Object(error.value) as { detail?: string }
  throw new ApiError(Number(error.status), detail)
}

const SIGN_IN_ERRORS: Record<number, string> = {
  401: 'Wrong email or password.',
}

/** Better Auth answers these, and its errors have no text for people. Only called from the browser, because the cookie has to come back. */
async function authenticate(action: 'sign-in/email' | 'sign-out', body: object) {
  const response = await fetch(`/api/auth/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null)
  if (response?.ok) return
  const status = response?.status ?? 0
  const { detail } = Object(await response?.json().catch(() => null)) as { detail?: string }
  throw new ApiError(status, detail ?? SIGN_IN_ERRORS[status])
}

const partial = ({ environment, service }: Omit<Part, 'project'>) => ({
  environment: environment === 'all' ? undefined : environment,
  service: service === 'all' ? undefined : service,
})

const scoped = ({ project, range, ...part }: Scope) => ({
  project: client().projects({ project }),
  query: { range, ...partial(part) },
})

/** What to split the requests by, and which number of each part to show over time */
export type Breakdown = { by: Dimension; measure: BreakdownMeasure; filter: RequestFilter }

/** One of the lists of routes, and what its first ones are */
export type RoutesIn = { filter: RequestFilter } & Partial<Pick<RoutesQuery, 'list' | 'sort' | 'order'>>

/** What an export is of: one organization by its ID, one project by its slug, or everything */
export type Exported = { organization: string } | { project: string } | 'installation'

function exportsOf(of: Exported) {
  if (of === 'installation') return client().exports
  return 'project' in of ? client().projects(of).exports : client().organizations(of).exports
}

export const api = {
  session: () => read(client().session.get()),
  /** Nothing once the account exists. Otherwise its email address has to be confirmed first. */
  signUp: async (input: SignUpInput) =>
    SignUpCodeSchema.safeParse(await read(client()['sign-up'].post(input))).data,
  signIn: (input: SignInInput) => authenticate('sign-in/email', input),
  signOut: () => authenticate('sign-out', {}),
  updateProfile: (input: ProfileInput) => read(client().account.patch(input)),
  changePassword: (input: ChangePasswordInput) => read(client().account.password.post(input)),
  invitation: (token: string) => read(client().invitations({ token }).get()),
  acceptInvitation: (token: string, input: AcceptInvitationInput) =>
    read(client().invitations({ token }).accept.post(input)),
  joinOrganization: (token: string) => read(client().invitations({ token }).join.post()),
  createPasswordReset: (user: string) => read(client().users({ user })['password-reset'].post()),
  forgotPassword: (input: ForgotPasswordInput) => read(client()['password-resets'].post(input)),
  passwordReset: (token: string) => read(client()['password-resets']({ token }).get()),
  resetPassword: (token: string, input: ResetPasswordInput) =>
    read(client()['password-resets']({ token }).post(input)),

  organizations: () => read(client().organizations.get()),
  createOrganization: (input: OrganizationInput) => read(client().organizations.post(input)),
  renameOrganization: (organization: string, input: OrganizationInput) =>
    read(client().organizations({ organization }).patch(input)),
  setAlertEmails: (organization: string, alertEmails: boolean) =>
    read(client().organizations({ organization }).membership.patch({ alertEmails })),
  deleteOrganization: (organization: string) => read(client().organizations({ organization }).delete()),
  members: (organization: string) => read(client().organizations({ organization }).members.get()),
  setMemberRole: (organization: string, member: string, role: OrganizationRole) =>
    read(client().organizations({ organization }).members({ member }).patch({ role })),
  removeMember: (organization: string, member: string) =>
    read(client().organizations({ organization }).members({ member }).delete()),
  invitations: (organization: string) => read(client().organizations({ organization }).invitations.get()),
  invite: (organization: string, input: InviteInput) =>
    read(client().organizations({ organization }).invitations.post(input)),
  revokeInvitation: (organization: string, invitation: string) =>
    read(client().organizations({ organization }).invitations({ invitation }).delete()),

  projects: () => read(client().projects.get()),
  createProject: (organization: string, input: CreateProjectInput) =>
    read(client().organizations({ organization }).projects.post(input)),
  createSample: (organization: string) =>
    read(client().organizations({ organization })['sample-project'].post()),
  projectSummaries: (organization: string, range: Range) =>
    read(client().organizations({ organization }).summaries.get({ query: { range } })),
  renameProject: (project: string, input: RenameProjectInput) =>
    read(client().projects({ project }).patch(input)),
  moveProject: (project: string, input: MoveProjectInput) =>
    read(client().projects({ project }).move.post(input)),
  deleteProject: (project: string) => read(client().projects({ project }).delete()),
  connection: (project: string) => read(client().projects({ project }).connection.get()),
  createApiKey: (project: string, input: CreateApiKeyInput) =>
    read(client().projects({ project })['api-keys'].post(input)),
  revokeApiKey: (project: string, key: string) =>
    read(client().projects({ project })['api-keys']({ key }).delete()),
  activity: (project: string) => read(client().projects({ project }).activity.get()),

  overview: (scope: Scope) => {
    const { project, query } = scoped(scope)
    return read(project.overview.get({ query }))
  },
  /** Always with every service, because it is about how they call each other */
  serviceMap: (scope: Scope) => {
    const { project, query } = scoped({ ...scope, service: 'all' })
    return read(project['service-map'].get({ query }))
  },
  situation: ({ project, ...part }: Part) =>
    read(
      client()
        .projects({ project })
        .situation.get({ query: partial(part) }),
    ),
  points: (scope: Scope, filter: RequestFilter) => {
    const { project, query } = scoped(scope)
    return read(project.points.get({ query: { ...query, ...filter } }))
  },
  timeline: (scope: Scope, filter: RequestFilter) => {
    const { project, query } = scoped(scope)
    return read(project.timeline.get({ query: { ...query, ...filter } }))
  },
  traffic: (scope: Scope, filter: RequestFilter) => {
    const { project, query } = scoped(scope)
    return read(project.traffic.get({ query: { ...query, ...filter } }))
  },
  timeSpent: (scope: Scope, filter: RequestFilter) => {
    const { project, query } = scoped(scope)
    return read(project['time-spent'].get({ query: { ...query, ...filter } }))
  },
  breakdown: (scope: Scope, { by, measure, filter }: Breakdown) => {
    const { project, query } = scoped(scope)
    return read(project.breakdown.get({ query: { ...query, ...filter, by, measure } }))
  },
  requests: (scope: Scope, search: RequestsSearch) => {
    const { project, query } = scoped(scope)
    return read(project.requests.get({ query: { ...query, ...search } }))
  },
  routes: (scope: Scope, { filter, ...list }: RoutesIn) => {
    const { project, query } = scoped(scope)
    return read(project.routes.get({ query: { ...query, ...filter, ...list } }))
  },
  routeNames: (project: string, q: string) =>
    read(client().projects({ project })['route-names'].get({ query: { q } })),
  routeName: (project: string, route: string) =>
    read(client().projects({ project })['route-names']({ route }).get()),
  route: (scope: Scope, route: string) => {
    const { project, query } = scoped({ ...scope, service: 'all' })
    return read(project.routes({ route }).get({ query }))
  },
  trace: (project: string, trace: string) => read(client().projects({ project }).traces({ trace }).get()),
  traceLogs: (project: string, trace: string) =>
    read(client().projects({ project }).traces({ trace }).logs.get()),
  traceMetrics: (project: string, trace: string) =>
    read(client().projects({ project }).traces({ trace }).metrics.get()),

  logs: (scope: Scope, search: LogsSearch) => {
    const { project, query } = scoped(scope)
    return read(project.logs.get({ query: { ...query, ...search } }))
  },
  logVolume: (scope: Scope, filter: LogFilter) => {
    const { project, query } = scoped(scope)
    return read(project['log-volume'].get({ query: { ...query, ...filter } }))
  },
  metrics: (scope: Scope) => {
    const { project, query } = scoped(scope)
    return read(project.metrics.get({ query }))
  },
  metric: (scope: Scope, metric: string, by?: string) => {
    const { project, query } = scoped(scope)
    return read(project.metrics({ metric }).get({ query: { ...query, by } }))
  },

  errors: ({ project, ...part }: Part) =>
    read(
      client()
        .projects({ project })
        .errors.get({ query: partial(part) }),
    ),
  error: (project: string, fingerprint: string) =>
    read(client().projects({ project }).errors({ fingerprint }).get()),
  setErrorStatus: (project: string, fingerprint: string, status: IssueStatus) =>
    read(client().projects({ project }).errors({ fingerprint }).patch({ status })),

  issues: ({ project, ...part }: Part, filter: IssuesSearch) =>
    read(
      client()
        .projects({ project })
        .issues.get({ query: { ...partial(part), ...filter } }),
    ),
  issue: (project: string, issue: string) => read(client().projects({ project }).issues({ issue }).get()),
  setIssueStatus: (project: string, issue: string, status: IssueStatus) =>
    read(client().projects({ project }).issues({ issue }).patch({ status })),
  explanation: (project: string, issue: string) =>
    read(client().projects({ project }).issues({ issue }).explanation.get()),
  requestExplanation: (project: string, issue: string) =>
    read(client().projects({ project }).issues({ issue }).explanation.post()),
  chat: (project: string, { kind, id }: ChatSubject) =>
    read(client().projects({ project }).chats({ kind })({ id }).get()),
  ask: (project: string, { kind, id }: ChatSubject, question: string) =>
    read(client().projects({ project }).chats({ kind })({ id }).post({ question })),
  clearChat: (project: string, { kind, id }: ChatSubject) =>
    read(client().projects({ project }).chats({ kind })({ id }).delete()),

  shares: (project: string) => read(client().projects({ project }).shares.get()),
  share: (project: string, input: ShareInput) => read(client().projects({ project }).shares.post(input)),
  stopSharing: (project: string, share: string) =>
    read(client().projects({ project }).shares({ share }).delete()),
  sharedPage: (token: string) => read(client().shared({ token }).get()),

  deploys: ({ project, ...part }: Part) =>
    read(
      client()
        .projects({ project })
        .deploys.get({ query: partial(part) }),
    ),
  comparedDeploys: ({ project, ...part }: Part) =>
    read(
      client()
        .projects({ project })
        .deploys.compared.get({ query: partial(part) }),
    ),
  deploy: (project: string, deploy: string) => read(client().projects({ project }).deploys({ deploy }).get()),

  uptime: (project: string) => read(client().projects({ project }).uptime.get()),
  addUptimeCheck: (project: string, input: UptimeCheckInput) =>
    read(client().projects({ project }).uptime.post(input)),
  deleteUptimeCheck: (project: string, check: string) =>
    read(client().projects({ project }).uptime({ check }).delete()),

  alerts: (project: string) => read(client().projects({ project }).alerts.get()),
  firingAlerts: (project: string) => read(client().projects({ project }).alerts.firing.get()),
  previewAlert: (project: string, condition: AlertCondition) =>
    read(client().projects({ project }).alerts.preview.post(condition)),
  createAlert: (project: string, input: AlertInput) =>
    read(client().projects({ project }).alerts.post(input)),
  updateAlert: (project: string, alert: string, input: AlertInput) =>
    read(client().projects({ project }).alerts({ alert }).put(input)),
  toggleAlert: (project: string, alert: string, enabled: boolean) =>
    read(client().projects({ project }).alerts({ alert }).patch({ enabled })),
  deleteAlert: (project: string, alert: string) =>
    read(client().projects({ project }).alerts({ alert }).delete()),

  healthCheckSettings: (project: string) => read(client().projects({ project })['health-checks'].get()),
  saveHealthCheckSettings: (project: string, settings: HealthCheckSettings) =>
    read(client().projects({ project })['health-checks'].put(settings)),
  previewHealthChecks: (project: string, settings: HealthCheckSettings) =>
    read(client().projects({ project })['health-checks'].preview.post(settings)),

  samplingPolicy: (project: string) => read(client().projects({ project }).sampling.get()),
  saveSamplingPolicy: (project: string, policy: SamplingPolicy) =>
    read(client().projects({ project }).sampling.put(policy)),
  previewSampling: (project: string, policy: SamplingPolicy) =>
    read(client().projects({ project }).sampling.preview.post(policy)),

  emailSettings: () => read(client().settings.email.get()),
  saveEmailSettings: (input: EmailSettings) => read(client().settings.email.put(input)),
  removeEmailSettings: () => read(client().settings.email.delete()),
  testEmailSettings: (input: EmailSettings) => read(client().settings.email.test.post(input)),

  exportContents: (of: Exported) => read(exportsOf(of).contents.get()),
  startExport: (of: Exported, input: ExportInput) => read(exportsOf(of).post(input)),
  exportStatus: (id: string) => read(client().exports({ export: id }).get()),
  /** The browser downloads this by itself, so the file never has to fit in the memory of the page */
  exportFileUrl: (id: string) => `/api/exports/${id}/file`,
  /** Into one organization, or without it a whole installation */
  openImport: (password: string, start: File, organization?: string) =>
    read(
      (organization ? client().organizations({ organization }) : client()).imports.post({ password, start }),
    ),
  sendImportPart: (id: string, part: number, bytes: File) =>
    read(client().imports({ import: id }).parts({ part }).put({ bytes })),
  finishImport: (id: string) => read(client().imports({ import: id }).finish.post()),
  importStatus: (id: string) => read(client().imports({ import: id }).get()),
  cancelImport: (id: string) => read(client().imports({ import: id }).delete()),
  status: () => read(client().status.get()),
  storage: () => read(client().settings.storage.get()),
  saveRetention: (input: Retention) => read(client().settings.storage.put(input)),

  assistants: () => read(client().assistants.get()),
  updateAssistant: ({ id, ...input }: UpdateAssistantInput & { id: string }) =>
    read(client().assistants({ assistant: id }).patch(input)),
  disconnectAssistant: (assistant: string) => read(client().assistants({ assistant }).delete()),
  assistantRequest: (request: string) => read(client()['assistant-requests'].get({ query: { request } })),
  answerAssistantRequest: (input: AssistantAnswerInput) => read(client()['assistant-requests'].post(input)),

  aiSetting: (organization: string) => read(client().organizations({ organization }).ai.get()),
  saveAiSetting: (organization: string, input: SaveAiSettingInput) =>
    read(client().organizations({ organization }).ai.put(input)),
  removeAiSetting: (organization: string) => read(client().organizations({ organization }).ai.delete()),

  usage: (organization: string, month: string | undefined) =>
    read(client().organizations({ organization }).usage.get({ query: { month } })),
  projectUsage: (project: string, month: string | undefined) =>
    read(client().projects({ project }).usage.get({ query: { month } })),
  usageLimit: (organization: string) => read(client().organizations({ organization }).usage.limit.get()),
  saveUsageLimit: (organization: string, limit: UsageLimit) =>
    read(client().organizations({ organization }).usage.limit.put(limit)),
  removeUsageLimit: (organization: string) =>
    read(client().organizations({ organization }).usage.limit.delete()),

  destinations: (organization: string) => read(client().organizations({ organization }).destinations.get()),
  addDestination: (organization: string, input: DestinationInput) =>
    read(client().organizations({ organization }).destinations.post(input)),
  updateDestination: (organization: string, destination: string, input: DestinationInput) =>
    read(client().organizations({ organization }).destinations({ destination }).put(input)),
  deleteDestination: (organization: string, destination: string) =>
    read(client().organizations({ organization }).destinations({ destination }).delete()),
  /** Before it is saved */
  testDestination: (organization: string, input: DestinationInput) =>
    read(client().organizations({ organization }).destinations.test.post(input)),
  testSavedDestination: (organization: string, destination: string) =>
    read(client().organizations({ organization }).destinations({ destination }).test.post()),
}
