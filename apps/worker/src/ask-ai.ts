import { type Checked, connectModel, failureMessage } from '@vittas/ai'
import { AiSetting } from '@vittas/contracts'
import { ownedByOperator } from '@vittas/postgres'
import { outbound } from '@vittas/runtime'
import type { JobContext } from './job'

/** How often to look for what people asked. They wait in front of the page for this. */
export const POLL_MS = 1_000
/** An answer takes seconds to minutes, but nothing here is busy meanwhile */
export const AT_ONCE = 100
/** A self-hosted model can only work on a few answers at a time. The rest of that organization's requests wait. */
export const AT_ONCE_PER_ORGANIZATION = 3
/** A model on a CPU may take 10 minutes for an answer, and is asked again when that one made something up */
export const TAKES_MS = 30 * 60_000

type Outcome<Content> =
  | { status: 'failed'; error: string; provider?: string; model?: string }
  | ({ status: 'ready'; provider: string; model: string } & Omit<Checked<Content>, 'problems'>)

type Request<Content> = {
  /** Whose key pays for it */
  organizationId: string
  ask: (model: ReturnType<typeof connectModel>) => Promise<Checked<Content>>
  /** Saves how it ended, whichever way */
  finish: (outcome: Outcome<Content> & { completedAt: Date }) => Promise<unknown>
  /** What was asked, for the log */
  about: Record<string, string>
}

/**
 * Asks the AI of an organization, with the key as it is now rather than when someone asked.
 * However it ends, the request no longer waits, because asking the same again costs the organization money.
 */
export async function askAi<Content>(
  { organizationId, ask, finish, about }: Request<Content>,
  { postgres, settings, signal, log }: JobContext,
) {
  const fail = (error: string, asked?: { provider: string; model: string }) =>
    finish({ status: 'failed', error, ...asked, completedAt: new Date() })

  const connection = await settings.of(organizationId).read(AiSetting)
  if (!connection) {
    await fail('This organization is no longer connected to an AI.')
    return
  }
  const { provider, model } = connection
  const isTrusted = await ownedByOperator(postgres, organizationId)
  const startedAt = performance.now()
  try {
    const { problems, ...answered } = await ask(connectModel(connection, outbound(isTrusted)))
    await finish({ status: 'ready', provider, model, ...answered, completedAt: new Date() })
    const tookMs = Math.round(performance.now() - startedAt)
    log.info('AI answered', { ...about, model, tookMs, problems })
  } catch (error) {
    // The next worker asks again
    signal.throwIfAborted()
    log.warn('AI could not answer', { ...about, model, error })
    await fail(
      failureMessage(error) ??
        'Something went wrong on our side. Try again, and check the worker log if it keeps failing.',
      { provider, model },
    )
  }
}
