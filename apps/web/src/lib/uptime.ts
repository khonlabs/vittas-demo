import type { Outage } from '@vittas/contracts'
import { uptimeName } from '@vittas/core/uptime'
import { count } from '~/lib/format'

/** Such as "api.example.com is down", for at least one address */
export const describeOutage = (down: Pick<Outage, 'url'>[]) =>
  down.length === 1
    ? `${uptimeName(down[0]!.url)} is down`
    : `${count(down.length, 'address', 'addresses')} are down`
