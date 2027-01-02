import { isAbout } from '@vittas/core'
import { schema, type Transaction } from '@vittas/postgres'
import { and, eq, inArray, sql } from 'drizzle-orm'

const { alertIssue, alertRule, project } = schema

type NewIssue = Pick<
  typeof schema.issue.$inferSelect,
  'id' | 'projectId' | 'kind' | 'environment' | 'routeId'
>

/**
 * The rules that tell about new issues in these projects. Neither the rules nor the projects can change until the transaction ends.
 * Everyone who changes both takes the project first, so nobody waits for each other.
 */
export async function rulesAboutIssues(tx: Transaction, projectIds: string[]) {
  const projects = await tx
    .select({ id: project.id, organizationId: project.organizationId, sample: project.sample })
    .from(project)
    .where(inArray(project.id, [...new Set(projectIds)]))
    .for('share')
  const rules = await tx
    .select()
    .from(alertRule)
    .where(
      and(
        alertRule.enabled,
        inArray(alertRule.organizationId, [...new Set(projects.map(({ organizationId }) => organizationId))]),
        eq(sql`${alertRule.condition} ->> 'metric'`, 'newIssue'),
      ),
    )
    .for('share')
  return rules.flatMap(({ id, organizationId, projectId, condition }) => {
    if (condition.metric !== 'newIssue') return []
    const watched = projects.filter((found) =>
      // Sample data breaks on purpose, so a rule for all projects would wake up the team for nothing
      projectId === null
        ? found.organizationId === organizationId && found.sample === null
        : found.id === projectId,
    )
    return { id, condition, projectIds: new Set(watched.map((found) => found.id)) }
  })
}

type Rule = Awaited<ReturnType<typeof rulesAboutIssues>>[number]

/**
 * Puts new issues in the next message of every rule about them. This happens in the transaction that saves the issues,
 * so wherever the worker stops and for however long, nobody misses one.
 */
export async function queueForAlerts(tx: Transaction, rules: Rule[], issues: NewIssue[]) {
  const waiting = rules.flatMap(({ id, condition, projectIds }) =>
    issues
      .filter((found) => projectIds.has(found.projectId) && isAbout(condition, found))
      .map((found) => ({ ruleId: id, issueId: found.id })),
  )
  if (waiting.length > 0) await tx.insert(alertIssue).values(waiting).onConflictDoNothing()
}
