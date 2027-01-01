import {
  ExportContentsSchema,
  ExportInputSchema,
  ExportStatusSchema,
  ImportPreviewSchema,
  ImportStatusSchema,
  OpenImportInputSchema,
} from '@vittas/contracts'
import type { schema } from '@vittas/postgres'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { SampleNotExportedError } from '../errors'
import { guards } from '../guards'
import { contentsOf, type ExportTarget } from '../transfer/contents'
import { createExports, createImports } from '../transfer/running-transfers'

const ExportParamsSchema = z.object({ export: z.uuid() })
const ImportParamsSchema = z.object({ import: z.uuid() })
const StartedSchema = z.object({ id: z.uuid() })

/** Anyone can create sample data again, and the worker looks after the one that is here */
function targetOf({ id, organizationId, sample }: typeof schema.project.$inferSelect): ExportTarget {
  if (sample) throw new SampleNotExportedError()
  return { organizationId, projectId: id }
}

/** A whole installation, one organization or one project as a file, and back. */
export const transfer = (context: Context) => {
  const exports = createExports(context)
  const imports = createImports(context)
  return (
    new Elysia({ name: 'transfer' })
      .use(guards(context))
      .get('/exports/contents', { operator: true, response: ExportContentsSchema }, () =>
        contentsOf(context, { telemetry: true }),
      )
      .post(
        '/exports',
        { operator: true, body: ExportInputSchema, response: StartedSchema },
        ({ body, user }) => ({ id: exports.start(user.id, body) }),
      )
      .get(
        '/organizations/:organization/exports/contents',
        { organization: 'admin', response: ExportContentsSchema },
        ({ organizationId }) => contentsOf(context, { telemetry: true, target: { organizationId } }),
      )
      .post(
        '/organizations/:organization/exports',
        { organization: 'admin', body: ExportInputSchema, response: StartedSchema },
        ({ body, user, organizationId }) => ({
          id: exports.start(user.id, { ...body, target: { organizationId } }),
        }),
      )
      .get(
        '/projects/:project/exports/contents',
        { project: 'admin', response: ExportContentsSchema },
        ({ project }) => contentsOf(context, { telemetry: true, target: targetOf(project) }),
      )
      .post(
        '/projects/:project/exports',
        { project: 'admin', body: ExportInputSchema, response: StartedSchema },
        ({ body, user, project }) => ({ id: exports.start(user.id, { ...body, target: targetOf(project) }) }),
      )
      // Only for who started it, whatever it is of
      .get(
        '/exports/:export',
        { user: true, params: ExportParamsSchema, response: ExportStatusSchema },
        ({ params, user }) => exports.statusOf(user.id, params.export),
      )
      .get('/exports/:export/file', { user: true, params: ExportParamsSchema }, async ({ params, user }) => {
        const { name, file } = await exports.download(user.id, params.export)
        return new Response(file, {
          headers: {
            'content-type': 'application/octet-stream',
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            'cache-control': 'no-store',
          },
        })
      })
      // Opening a file with a password is a lot of work for the server, and until the first account anyone can ask for it
      .post(
        '/imports',
        { installer: true, atMost: 20, body: OpenImportInputSchema, response: ImportPreviewSchema },
        async ({ body: { password, start }, installer }) =>
          imports.open(installer?.id ?? 'installer', { password, start: await start.bytes() }),
      )
      .post(
        '/organizations/:organization/imports',
        {
          organization: 'admin',
          atMost: 20,
          body: OpenImportInputSchema,
          response: ImportPreviewSchema,
        },
        async ({ body: { password, start }, user, organizationId }) =>
          imports.open(user.id, { password, start: await start.bytes(), organizationId }),
      )
      // On a new installation nobody is signed in, not even after the import. So whoever knows the random ID that starting returned may go on.
      .put(
        '/imports/:import/parts/:part',
        {
          params: ImportParamsSchema.extend({ part: z.coerce.number().int().min(0) }),
          body: z.object({ bytes: z.file() }),
          response: ImportStatusSchema,
        },
        async ({ params, body }) => imports.receive(params.import, params.part, await body.bytes.bytes()),
      )
      .post(
        '/imports/:import/finish',
        { params: ImportParamsSchema, response: ImportStatusSchema },
        ({ params }) => imports.finish(params.import),
      )
      .get('/imports/:import', { params: ImportParamsSchema, response: ImportStatusSchema }, ({ params }) =>
        imports.statusOf(params.import),
      )
      .delete('/imports/:import', { params: ImportParamsSchema }, async ({ params, status }) => {
        await imports.cancel(params.import)
        return status(204)
      })
  )
}
