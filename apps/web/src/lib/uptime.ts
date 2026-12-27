import type { UptimeCheck } from '@vittas/contracts'
import { uptimeName } from '@vittas/core/uptime'
import { count } from '~/lib/format'

/** Such as "api.example.com is down". Null when every address is up. */
export function describeOutage(checks: UptimeCheck[]) {
  const [first, ...others] = checks.filter((check) => check.downSince !== null)
  if (!first) return null
  return others.length > 0
    ? `${count(others.length + 1, 'address', 'addresses')} are down`
    : `${uptimeName(first.url)} is down`
}
