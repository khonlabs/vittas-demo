import {
  AlertInputSchema,
  CreateProjectInputSchema,
  DestinationInputSchema,
  HealthCheckSettingsSchema,
  MAX_UPTIME_CHECKS,
  SamplingPolicySchema,
  SlugSchema,
  UptimeCheckInputSchema,
  UsageLimitSchema,
} from '@vittas/contracts'
import { type Database, schema } from '@vittas/postgres'
import { z } from 'zod'
import { DamagedExportError } from '../errors'

const { alertRule, destination, project, samplingPolicy, uptimeCheck, usageLimit } = schema

/**
 * Whoever imports the file of an organization could have written it. So the rows that decide what Vittas does, such as
 * which address it calls and how often, follow the same rules as what people enter.
 */
export async function checkRows(file: Database) {
  const uptimeChecks = await file.select().from(uptimeCheck)
  const isValid = [
    (await file.select().from(project)).every(
      ({ name, slug, formerSlugs, healthCheckPaths }) =>
        CreateProjectInputSchema.safeParse({ name }).success &&
        z.array(SlugSchema).safeParse([slug, ...(formerSlugs ?? [])]).success &&
        HealthCheckSettingsSchema.safeParse({ paths: healthCheckPaths }).success,
    ),
    (await file.select().from(samplingPolicy)).every((row) => SamplingPolicySchema.safeParse(row).success),
    uptimeChecks.length <= MAX_UPTIME_CHECKS &&
      uptimeChecks.every((row) => UptimeCheckInputSchema.safeParse(row).success),
    (await file.select().from(alertRule)).every(
      (row) =>
        AlertInputSchema.safeParse({
          ...row,
          allProjects: row.projectId === null,
          // Where a rule sends is in rows of its own, which PostgreSQL checks
          destinations: [row.id],
        }).success,
    ),
    (await file.select().from(destination)).every(
      ({ kind, name, target }) =>
        kind === 'everyone' || DestinationInputSchema.safeParse({ kind, name: name ?? '', target }).success,
    ),
    (await file.select().from(usageLimit)).every(
      (row) => UsageLimitSchema.safeParse({ ...row, destinations: [] }).success,
    ),
  ]
  if (isValid.includes(false)) throw new DamagedExportError()
}
