import { z } from 'zod'
import { NewPasswordSchema } from './account'

/* Everything in an installation as one file, to come back to later or to move to another machine. */

/** What a file has inside, to show before anything is imported */
export const ExportContentsSchema = z.object({
  organizations: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      projects: z.array(z.object({ id: z.uuid(), name: z.string() })),
    }),
  ),
  accounts: z.number(),
  /** Null when traces, logs and metrics were left out. `from` and `to` are the first and the last request, and null without any. */
  telemetry: z
    .object({ records: z.number(), from: z.number().nullable(), to: z.number().nullable() })
    .nullable(),
})
export type ExportContents = z.infer<typeof ExportContentsSchema>

/** The first thing in every file. The schema of the data is not in here, because `migrations` tells how to make it again. */
export const ExportManifestSchema = z.object({
  /** How the file is packed. It only changes when an older Vitthas could not even open the file. */
  format: z.literal(1),
  createdAt: z.number(),
  /** The version of the data: every migration that made the tables that it came from */
  migrations: z.object({ postgres: z.array(z.string()), clickhouse: z.array(z.string()) }),
  /** The VITTHAS_SECRET that encrypted the settings in the file */
  secret: z.string(),
  contents: ExportContentsSchema,
})
export type ExportManifest = z.infer<typeof ExportManifestSchema>

export const ExportInputSchema = z.object({
  password: NewPasswordSchema,
  /** Traces, logs and metrics, which are most of the file */
  telemetry: z.boolean(),
})
export type ExportInput = z.infer<typeof ExportInputSchema>

export const ExportStatusSchema = z.object({
  state: z.enum(['waiting', 'running', 'done', 'failed']),
  /** Records of telemetry that are in the file so far */
  records: z.number(),
  total: z.number(),
})
export type ExportStatus = z.infer<typeof ExportStatusSchema>

/** A file goes up in parts, because reverse proxies refuse or cut off long uploads */
export const IMPORT_PART_BYTES = 8 * 1024 * 1024

/** Enough of the file to read its manifest */
export const OpenImportInputSchema = z.object({
  password: z.string().min(1, 'Enter the password of the file'),
  start: z.file(),
})

/** What an import would do. Nothing changes before its first part arrives. */
export const ImportPreviewSchema = z.object({
  id: z.uuid(),
  createdAt: z.number(),
  contents: ExportContentsSchema,
  /** IDs of the organizations and projects that are here already. They stay as they are. */
  existing: z.array(z.uuid()),
  /** How many days imported telemetry is kept, counted from the import */
  retentionDays: z.number(),
})
export type ImportPreview = z.infer<typeof ImportPreviewSchema>

export const ImportStatusSchema = z.discriminatedUnion('state', [
  /** `receiving` until the last part has arrived, then `finishing` */
  z.object({ state: z.enum(['receiving', 'finishing']) }),
  z.object({
    state: z.literal('done'),
    /** Settings that could not be opened, such as an AI key, and have to be entered again */
    lostSettings: z.number(),
  }),
  z.object({ state: z.literal('failed'), detail: z.string() }),
])
export type ImportStatus = z.infer<typeof ImportStatusSchema>
