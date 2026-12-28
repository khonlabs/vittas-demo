import type { ExportInput, ExportStatus, ImportPreview, ImportStatus } from '@vittas/contracts'
import { HTTPError } from 'elysia'
import type { Context } from '../context'
import { ImportGoneError, ImportRunningError, NotFoundError } from '../errors'
import { createExport } from './export'
import { importFile, previewOf } from './import'

/*
 * The export and the import that are going on. They are only in memory, because the web app is one process and both end with it.
 * There is one of each at a time, and a new one takes the place of one that somebody left open.
 */

type ExportJob = { id: string; input: ExportInput; status: ExportStatus }

export function createExports(context: Context) {
  let current: ExportJob | undefined
  const jobOf = (id: string) => {
    if (current?.id !== id) throw new NotFoundError()
    return current
  }
  return {
    start(input: ExportInput) {
      current = { id: crypto.randomUUID(), input, status: { state: 'waiting', records: 0, total: 0 } }
      return current.id
    },
    statusOf: (id: string) => jobOf(id).status,
    /** The file, made while it is downloaded, so it never has to fit on the disk of the server */
    async download(id: string) {
      const { input, status } = jobOf(id)
      if (status.state !== 'waiting') throw new NotFoundError()
      status.state = 'running'
      try {
        const { manifest, file } = await createExport(context, input, (records) => {
          status.records += records
        })
        status.total = manifest.contents.telemetry?.records ?? 0
        const reader = file.getReader()
        const watched = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read()
              // Whoever downloads it left in the meantime
              if (status.state === 'failed') return
              if (!done) return controller.enqueue(value)
              status.state = 'done'
              controller.close()
            } catch (error) {
              status.state = 'failed'
              context.log.error('Export failed', { error })
              // The browser then shows the download as failed, and does not keep half a file
              controller.error(error)
            }
          },
          async cancel(reason) {
            status.state = 'failed'
            await reader.cancel(reason)
          },
        })
        return { createdAt: manifest.createdAt, file: watched }
      } catch (error) {
        status.state = 'failed'
        throw error
      }
    },
  }
}

/** Someone who closed the page in the middle of an import does not come back to it */
const IDLE_MS = 10 * 60_000

type ImportJob = {
  id: string
  password: string
  status: ImportStatus
  nextPart: number
  upload?: { writer: WritableStreamDefaultWriter<Uint8Array>; finished: Promise<void> }
  idle?: Timer
}

const FAILED =
  'The file could not be imported, and nothing was changed. The log of the web service has the reason.'

export function createImports(context: Context) {
  let current: ImportJob | undefined
  const jobOf = (id: string) => {
    if (current?.id !== id) throw new ImportGoneError()
    return current
  }

  /** Does nothing when it has ended already */
  async function stop({ status, upload, idle }: ImportJob) {
    if (status.state === 'finishing') throw new ImportRunningError()
    clearTimeout(idle)
    await upload?.writer.abort(new ImportGoneError()).catch(() => {})
    await upload?.finished
  }

  function begin(job: ImportJob) {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    const run = async () => {
      try {
        const { lostSettings } = await importFile(context, { password: job.password, file: readable }, () => {
          job.status = { state: 'finishing' }
        })
        job.status = { state: 'done', lostSettings }
        context.log.info('Import finished')
      } catch (error) {
        if (!(error instanceof HTTPError)) context.log.error('Import failed', { error })
        job.status = {
          state: 'failed',
          detail: error instanceof HTTPError ? String(error.detail) : FAILED,
        }
        // Whoever sends the next part should not wait for someone to read it
        await writer.abort(error).catch(() => {})
      }
    }
    return { writer, finished: run() }
  }

  return {
    async open(password: string, start: Uint8Array): Promise<ImportPreview> {
      const preview = await previewOf(context, password, start)
      if (current) await stop(current)
      const id = crypto.randomUUID()
      current = { id, password, status: { state: 'receiving' }, nextPart: 0 }
      return { id, ...preview }
    },
    /** Parts arrive in order. One that is sent again, because its answer got lost, is ignored. */
    async receive(id: string, part: number, bytes: Uint8Array) {
      const job = jobOf(id)
      if (part > job.nextPart) throw new ImportGoneError()
      if (part === job.nextPart) {
        job.nextPart++
        job.upload ??= begin(job)
        clearTimeout(job.idle)
        job.idle = setTimeout(() => void stop(job).catch(() => {}), IDLE_MS)
        await Promise.race([job.upload.writer.write(bytes).catch(() => {}), job.upload.finished])
      }
      return job.status
    },
    async finish(id: string) {
      const { upload, idle } = jobOf(id)
      clearTimeout(idle)
      await upload?.writer.close().catch(() => {})
      return jobOf(id).status
    },
    statusOf: (id: string) => jobOf(id).status,
    async cancel(id: string) {
      await stop(jobOf(id))
      current = undefined
    },
  }
}
