import type {
  ExportInput,
  ExportManifest,
  ExportStatus,
  ImportPreview,
  ImportStatus,
} from '@vittas/contracts'
import { HTTPError } from 'elysia'
import type { Context } from '../context'
import {
  ExportRunningError,
  ImportGoneError,
  ImportRunningError,
  ImportsBusyError,
  NotFoundError,
} from '../errors'
import type { ExportTarget } from './contents'
import { createExport } from './export'
import { importFile, previewOf } from './import'

/*
 * The exports and imports that are going on. They are only in memory, because the web app is one process and both end with it.
 * Everyone has one of each at a time, and a new one takes the place of one that they left open.
 */

/** The page asks for the file right after it started an export. Later, the person may not be allowed to have it any more. */
const WAITING_MS = 60_000

type ExportJob = {
  id: string
  startedAt: number
  input: ExportInput & { target?: ExportTarget }
  status: ExportStatus
}

/** Says what is in the file, for people who export several projects on the same day */
function fileName({ createdAt, contents }: ExportManifest, target?: ExportTarget) {
  const [organization] = contents.organizations
  const source = target?.projectId ? organization?.projects[0] : target && organization
  const words = source?.name.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  return `${['vittas', ...words, new Date(createdAt).toISOString().slice(0, 10)].join('-')}.tar.age`
}

export function createExports(context: Context) {
  const jobs = new Map<string, ExportJob>()
  const jobOf = (userId: string, id: string) => {
    const job = jobs.get(userId)
    if (job?.id !== id) throw new NotFoundError()
    return job
  }
  return {
    start(userId: string, input: ExportJob['input']) {
      if (jobs.get(userId)?.status.state === 'running') throw new ExportRunningError()
      const id = crypto.randomUUID()
      jobs.set(userId, {
        id,
        startedAt: Date.now(),
        input,
        status: { state: 'waiting', records: 0, total: 0 },
      })
      return id
    },
    statusOf: (userId: string, id: string) => jobOf(userId, id).status,
    /** The file, made while it is downloaded, so it never has to fit on the disk of the server */
    async download(userId: string, id: string) {
      const { input, status, startedAt } = jobOf(userId, id)
      if (status.state !== 'waiting' || startedAt < Date.now() - WAITING_MS) throw new NotFoundError()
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
        return { name: fileName(manifest, input.target), file: watched }
      } catch (error) {
        status.state = 'failed'
        throw error
      }
    },
  }
}

/** Someone who closed the page in the middle of an import does not come back to it */
const IDLE_MS = 10 * 60_000

/** Each one has databases of its own, which take memory and disk from everyone */
const MAX_RUNNING = 3

/** Their passwords are tried one after the other, and whoever comes later would wait for too long */
const MAX_OPENING = 5

type ImportJob = {
  id: string
  password: string
  /** Where the projects of the file go. Left out for a whole installation. */
  organizationId?: string
  status: ImportStatus
  nextPart: number
  upload?: { writer: WritableStreamDefaultWriter<Uint8Array>; finished: Promise<void> }
  idle?: Timer
}

const FAILED =
  'The file could not be imported, and nothing was changed. The log of the web service has the reason.'

const isRunning = ({ upload, status: { state } }: ImportJob) =>
  upload !== undefined && (state === 'receiving' || state === 'finishing')

type Opening = { password: string; start: Uint8Array; organizationId?: string }

export function createImports(context: Context) {
  /** By who started them */
  const jobs = new Map<string, ImportJob>()
  let opening = 0
  const jobOf = (id: string) => {
    const job = [...jobs.values()].find((candidate) => candidate.id === id)
    if (!job) throw new ImportGoneError()
    return job
  }

  /** Does nothing when it has ended already */
  async function stop({ status, upload, idle }: ImportJob) {
    if (status.state === 'finishing') throw new ImportRunningError()
    clearTimeout(idle)
    await upload?.writer.abort(new ImportGoneError()).catch(() => {})
    await upload?.finished
  }

  function begin(job: ImportJob) {
    if ([...jobs.values()].filter(isRunning).length >= MAX_RUNNING) throw new ImportsBusyError()
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    const run = async () => {
      try {
        const { id, password, organizationId } = job
        const source = { id, password, organizationId, file: readable }
        const { lostSettings } = await importFile(context, source, () => {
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
    /** `owner` is an account, or anything else that tells people apart */
    async open(owner: string, { password, start, organizationId }: Opening): Promise<ImportPreview> {
      if (opening >= MAX_OPENING) throw new ImportsBusyError()
      opening++
      const preview = await previewOf(context, { password, start, organizationId }).finally(() => opening--)
      const left = jobs.get(owner)
      if (left) await stop(left)
      const id = crypto.randomUUID()
      jobs.set(owner, { id, password, organizationId, status: { state: 'receiving' }, nextPart: 0 })
      return { id, ...preview }
    },
    /** Parts arrive in order. One that is sent again, because its answer got lost, is ignored. */
    async receive(id: string, part: number, bytes: Uint8Array) {
      const job = jobOf(id)
      if (part > job.nextPart) throw new ImportGoneError()
      if (part === job.nextPart) {
        job.upload ??= begin(job)
        job.nextPart++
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
      const job = jobOf(id)
      await stop(job)
      for (const [owner, { id: running }] of jobs) if (running === id) jobs.delete(owner)
    },
  }
}
