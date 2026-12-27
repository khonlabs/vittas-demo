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
  },
  issueExplanation: {
    issue: r.one.issue({ from: r.issueExplanation.issueId, to: r.issue.id, optional: false }),
  },
  alertRule: {
    project: r.one.project({ from: r.alertRule.projectId, to: r.project.id, optional: false }),
    incidents: r.many.alertIncident({ from: r.alertRule.id, to: r.alertIncident.ruleId }),
  },
  alertIncident: {
    rule: r.one.alertRule({ from: r.alertIncident.ruleId, to: r.alertRule.id, optional: false }),
    deliveries: r.many.notificationDelivery({
      from: r.alertIncident.id,
      to: r.notificationDelivery.incidentId,
    }),
  },
  notificationDelivery: {
    incident: r.one.alertIncident({
      from: r.notificationDelivery.incidentId,
      to: r.alertIncident.id,
      optional: false,
    }),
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
    notices: r.many.usageNotice({ from: r.usageLimit.organizationId, to: r.usageNotice.organizationId }),
  },
  usageNotice: {
    limit: r.one.usageLimit({
      from: r.usageNotice.organizationId,
      to: r.usageLimit.organizationId,
      optional: false,
    }),
  },
}))
