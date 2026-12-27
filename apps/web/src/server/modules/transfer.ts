import {
  ExportContentsSchema,
  ExportInputSchema,
  ExportStatusSchema,
  ImportPreviewSchema,
  ImportStatusSchema,
  OpenImportInputSchema,
} from '@vittas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import { contentsOf } from '../transfer/contents'
import { createExports, createImports } from '../transfer/running-transfers'

const ExportParamsSchema = z.object({ export: z.uuid() })
const ImportParamsSchema = z.object({ import: z.uuid() })

const fileName = (createdAt: number) => `vittas-${new Date(createdAt).toISOString().slice(0, 10)}.tar.age`

/** Everything in this installation as one file, and back. */
export const transfer = (context: Context) => {
  const exports = createExports(context)
  const imports = createImports(context)
  return (
    new Elysia({ name: 'transfer' })
      .use(guards(context))
      .get('/exports/contents', { operator: true, response: ExportContentsSchema }, () =>
        contentsOf(context, true),
      )
      .post(
        '/exports',
        { operator: true, body: ExportInputSchema, response: z.object({ id: z.uuid() }) },
        ({ body }) => ({ id: exports.start(body) }),
      )
      .get(
        '/exports/:export',
        { operator: true, params: ExportParamsSchema, response: ExportStatusSchema },
        ({ params }) => exports.statusOf(params.export),
      )
      .get('/exports/:export/file', { operator: true, params: ExportParamsSchema }, async ({ params }) => {
        const { createdAt, file } = await exports.download(params.export)
        return new Response(file, {
          headers: {
            'content-type': 'application/octet-stream',
            'content-disposition': `attachment; filename="${fileName(createdAt)}"`,
            'cache-control': 'no-store',
          },
        })
      })
      // On a new installation nobody is signed in, not even after the import. So whoever knows the random ID that starting returned may go on.
      .post(
        '/imports',
        { installer: true, body: OpenImportInputSchema, response: ImportPreviewSchema },
        async ({ body: { password, start } }) => imports.open(password, await start.bytes()),
      )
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
