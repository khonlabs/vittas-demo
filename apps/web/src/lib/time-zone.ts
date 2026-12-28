import { createIsomorphicFn } from '@tanstack/react-start'
import { getCookie, getRequest } from '@tanstack/react-start/server'
import { type Clock, clockIn } from '@vittas/core/format'

const COOKIE = 'time-zone'

/**
 * Only the browser knows the time zone, so it leaves it in a cookie for the server.
 * A page that the server wrote for another zone is loaded again before anyone sees it, unless cookies are blocked.
 */
export const timeZoneScript = `{
  const zone = '${COOKIE}=' + Intl.DateTimeFormat().resolvedOptions().timeZone
  const isKnown = () => document.cookie.split('; ').includes(zone)
  if (!isKnown()) {
    document.cookie = zone + '; path=/; max-age=31536000; samesite=lax'
    if (isKnown()) {
      stop()
      location.reload()
    }
  }
}`

const clocks = new WeakMap<Request, Clock>()
let local: Clock | undefined

/** Anyone can write anything in a cookie */
function clockFrom(timeZone = 'UTC') {
  try {
    return clockIn(timeZone)
  } catch {
    return clockIn('UTC')
  }
}

/** The clock of the person looking at the page, also while the page renders on the server */
export const viewerClock = createIsomorphicFn()
  .server(() => {
    const request = getRequest()
    const clock = clocks.get(request) ?? clockFrom(getCookie(COOKIE))
    clocks.set(request, clock)
    return clock
  })
  .client(() => (local ??= clockIn()))
