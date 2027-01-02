import { z } from 'zod'

/** Everything that the worker does on its own, by the names that its log uses */
export const JobNameSchema = z.enum([
  'group-errors',
  'detect-issues',
  'detect-deployments',
  'check-uptime',
  'evaluate-alerts',
  'tell-new-issues',
  'deliver-notifications',
  'watch-usage-limits',
  'explain-issues',
  'answer-questions',
  'prepare-samples',
  'delete-old-telemetry',
  'remove-deleted-telemetry',
  'forget-unused-assistants',
  'forget-expired-shares',
])
export type JobName = z.infer<typeof JobNameSchema>

/** A job that should have ended well again by now, because the worker is down, hangs, or the job keeps failing */
export const LateJobSchema = z.object({
  job: JobNameSchema,
  /** When it last ended well, in epoch ms. Null when it never did. */
  since: z.number().nullable(),
  /** Why it failed the last time. Null when it didn't fail, and for people who can't do anything about it. */
  error: z.string().nullable(),
})
export type LateJob = z.infer<typeof LateJobSchema>

/** Whether Vittas itself works, for the people who look at its pages. They would otherwise take silence for good news. */
export const StatusSchema = z.object({
  /** Empty when all is well */
  late: z.array(LateJobSchema),
  /** Nothing new is stored until there is space */
  isDiskFull: z.boolean(),
})
export type Status = z.infer<typeof StatusSchema>

/** Whether Vittas itself works, for a monitor outside of it. It needs no account, so it only names the part. */
export const HealthSchema = z.object({
  failing: z.array(z.enum(['postgres', 'clickhouse', 'disk', 'worker'])),
})
export type Health = z.infer<typeof HealthSchema>
