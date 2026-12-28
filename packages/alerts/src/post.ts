import { PrivateAddressError } from '@vittas/runtime'

/** Long enough for a receiver that just woke up, and shorter than Docker waits for the worker to stop */
export const SEND_TIMEOUT_MS = 15_000

/** How much of a server's own words people get to see */
export const REASON_MAX = 300

/** Delivery failed. Users see `message` as is, so it has to say where to fix it. */
export class DeliveryError extends Error {
  override name = 'DeliveryError'
}

type Post = {
  url: string
  headers: Record<string, string>
  body: string | FormData
  /** Decides which addresses can be reached, see `outbound` */
  fetch?: typeof fetch
}

/** Sends one POST request. `receiver` is what error messages call the other side. */
export async function post(receiver: string, { url, headers, body, fetch: send = fetch }: Post) {
  const response = await send(url, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  }).catch((cause: Error) => {
    if (cause instanceof PrivateAddressError) throw new DeliveryError(cause.message, { cause })
    throw new DeliveryError(
      cause.name === 'TimeoutError'
        ? `The ${receiver} did not answer within ${SEND_TIMEOUT_MS / 1000} seconds`
        : `Couldn't reach the ${receiver}. Check the URL and the network.`,
      { cause },
    )
  })
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel()
    throw new DeliveryError(`The ${receiver} redirects to another address. Use the final URL instead.`)
  }
  return response
}
