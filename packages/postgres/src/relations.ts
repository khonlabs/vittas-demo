import { defineRelations } from 'drizzle-orm'
import * as schema from './schema'

export const relations = defineRelations(schema, (r) => ({
  user: {
    sessions: r.many.session({ from: r.user.id, to: r.session.userId }),
    accounts: r.many.account({ from: r.user.id, to: r.account.userId }),
  },
  session: { user: r.one.user({ from: r.session.userId, to: r.user.id }) },
  account: { user: r.one.user({ from: r.account.userId, to: r.user.id }) },
  organization: {
    members: r.many.organizationMember({
      from: r.organization.id,
      to: r.organizationMember.organizationId,
    }),
    projects: r.many.project({ from: r.organization.id, to: r.project.organizationId }),
    invitations: r.many.invitation({ from: r.organization.id, to: r.invitation.organizationId }),
    usageLimit: r.one.usageLimit({ from: r.organization.id, to: r.usageLimit.organizationId }),
    destinations: r.many.destination({ from: r.organization.id, to: r.destination.organizationId }),
    alertRules: r.many.alertRule({ from: r.organization.id, to: r.alertRule.organizationId }),
  },
  organizationMember: {
    organization: r.one.organization({
      from: r.organizationMember.organizationId,
      to: r.organization.id,
      optional: false,
    }),
    user: r.one.user({ from: r.organizationMember.userId, to: r.user.id, optional: false }),
  },
  invitation: {
    organization: r.one.organization({
      from: r.invitation.organizationId,
      to: r.organization.id,
      optional: false,
    }),
    inviter: r.one.user({ from: r.invitation.createdBy, to: r.user.id }),
  },
  project: {
    organization: r.one.organization({
      from: r.project.organizationId,
      to: r.organization.id,
      optional: false,
    }),
    apiKeys: r.many.apiKey({ from: r.project.id, to: r.apiKey.projectId }),
    samplingPolicy: r.one.samplingPolicy({ from: r.project.id, to: r.samplingPolicy.projectId }),
    deployments: r.many.deployment({ from: r.project.id, to: r.deployment.projectId }),
    issues: r.many.issue({ from: r.project.id, to: r.issue.projectId }),
    alertRules: r.many.alertRule({ from: r.project.id, to: r.alertRule.projectId }),
    shareLinks: r.many.shareLink({ from: r.project.id, to: r.shareLink.projectId }),
    uptimeChecks: r.many.uptimeCheck({ from: r.project.id, to: r.uptimeCheck.projectId }),
  },
  uptimeCheck: {
    project: r.one.project({ from: r.uptimeCheck.projectId, to: r.project.id, optional: false }),
    results: r.many.uptimeResult({ from: r.uptimeCheck.id, to: r.uptimeResult.checkId }),
  },
  shareLink: {
    project: r.one.project({ from: r.shareLink.projectId, to: r.project.id, optional: false }),
    creator: r.one.user({ from: r.shareLink.createdBy, to: r.user.id }),
  },
  apiKey: {
    project: r.one.project({ from: r.apiKey.projectId, to: r.project.id, optional: false }),
    samplingPolicy: r.one.samplingPolicy({
      from: r.apiKey.projectId,
      to: r.samplingPolicy.projectId,
      optional: false,
    }),
  },
  issue: {
    project: r.one.project({ from: r.issue.projectId, to: r.project.id, optional: false }),
    suspectDeployment: r.one.deployment({ from: r.issue.suspectDeploymentId, to: r.deployment.id }),
    explanations: r.many.issueExplanation({ from: r.issue.id, to: r.issueExplanation.issueId }),
    /** None for an issue that is not about an error */
    fingerprints: r.many.errorFingerprint({ from: r.issue.id, to: r.errorFingerprint.issueId }),
  },
  errorFingerprint: {
    issue: r.one.issue({ from: r.errorFingerprint.issueId, to: r.issue.id, optional: false }),
  },
  chatQuestion: {
    project: r.one.project({ from: r.chatQuestion.projectId, to: r.project.id, optional: false }),
    /** None for a question about a request */
    issue: r.one.issue({ from: r.chatQuestion.issueId, to: r.issue.id }),
    asker: r.one.user({ from: r.chatQuestion.askedBy, to: r.user.id }),
  },
  issueExplanation: {
    issue: r.one.issue({ from: r.issueExplanation.issueId, to: r.issue.id, optional: false }),
  },
  destination: {
    organization: r.one.organization({
      from: r.destination.organizationId,
      to: r.organization.id,
      optional: false,
    }),
    rules: r.many.alertRule({
      from: r.destination.id.through(r.alertRuleDestination.destinationId),
      to: r.alertRule.id.through(r.alertRuleDestination.ruleId),
    }),
    usageLimits: r.many.usageLimit({
      from: r.destination.id.through(r.usageLimitDestination.destinationId),
      to: r.usageLimit.organizationId.through(r.usageLimitDestination.organizationId),
    }),
    deliveries: r.many.delivery({ from: r.destination.id, to: r.delivery.destinationId }),
  },
  alertRule: {
    organization: r.one.organization({
      from: r.alertRule.organizationId,
      to: r.organization.id,
      optional: false,
    }),
    /** None for a rule that watches every project */
    project: r.one.project({ from: r.alertRule.projectId, to: r.project.id }),
    destinations: r.many.destination({
      from: r.alertRule.id.through(r.alertRuleDestination.ruleId),
      to: r.destination.id.through(r.alertRuleDestination.destinationId),
    }),
    incidents: r.many.alertIncident({ from: r.alertRule.id, to: r.alertIncident.ruleId }),
    notices: r.many.alertNotice({ from: r.alertRule.id, to: r.alertNotice.ruleId }),
    issues: r.many.alertIssue({ from: r.alertRule.id, to: r.alertIssue.ruleId }),
  },
  alertIncident: {
    rule: r.one.alertRule({ from: r.alertIncident.ruleId, to: r.alertRule.id, optional: false }),
    project: r.one.project({ from: r.alertIncident.projectId, to: r.project.id, optional: false }),
    check: r.one.uptimeCheck({ from: r.alertIncident.checkId, to: r.uptimeCheck.id }),
    notices: r.many.alertNotice({ from: r.alertIncident.id, to: r.alertNotice.incidentId }),
  },
  alertIssue: {
    issue: r.one.issue({ from: r.alertIssue.issueId, to: r.issue.id, optional: false }),
  },
  alertNotice: {
    incident: r.one.alertIncident({ from: r.alertNotice.incidentId, to: r.alertIncident.id }),
    deliveries: r.many.delivery({ from: r.alertNotice.id, to: r.delivery.alertNoticeId }),
  },
  delivery: {
    alertNotice: r.one.alertNotice({ from: r.delivery.alertNoticeId, to: r.alertNotice.id }),
    usageNotice: r.one.usageNotice({ from: r.delivery.usageNoticeId, to: r.usageNotice.id }),
    destination: r.one.destination({
      from: r.delivery.destinationId,
      to: r.destination.id,
      optional: false,
    }),
    user: r.one.user({ from: r.delivery.userId, to: r.user.id }),
  },
  oauthConsent: {
    client: r.one.oauthClient({
      from: r.oauthConsent.clientId,
      to: r.oauthClient.clientId,
      optional: false,
    }),
    organizations: r.many.assistantOrganization({
      from: r.oauthConsent.id,
      to: r.assistantOrganization.consentId,
    }),
  },
  usageLimit: {
    organization: r.one.organization({
      from: r.usageLimit.organizationId,
      to: r.organization.id,
      optional: false,
    }),
    destinations: r.many.destination({
      from: r.usageLimit.organizationId.through(r.usageLimitDestination.organizationId),
      to: r.destination.id.through(r.usageLimitDestination.destinationId),
    }),
    notices: r.many.usageNotice({ from: r.usageLimit.organizationId, to: r.usageNotice.organizationId }),
  },
  usageNotice: {
    limit: r.one.usageLimit({
      from: r.usageNotice.organizationId,
      to: r.usageLimit.organizationId,
      optional: false,
    }),
    deliveries: r.many.delivery({ from: r.usageNotice.id, to: r.delivery.usageNoticeId }),
  },
}))
