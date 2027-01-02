import type { RoutesIn } from '~/lib/api'
import { type RequestsSearch, RequestsSearchSchema, RouteSortSchema, type TrafficSearch } from '~/lib/search'

/** Next to a chart of response times, people look for the slow ones. Otherwise the latest say the most. */
export const usualOrder = ({ measure }: TrafficSearch) => (measure === 'p95' ? 'duration' : 'time')

/** What the list of requests asks for. The page's order can also be one of the list of routes, which is dropped here. */
export function requestsIn(search: TrafficSearch): RequestsSearch {
  const requests = RequestsSearchSchema.parse(search)
  return { ...requests, sort: requests.sort ?? usualOrder(search) }
}

/** What the list of routes asks for. The tabs count every list, so this is also read while another one is open. */
export const routesIn = (search: TrafficSearch): RoutesIn => ({
  filter: search,
  list: search.list === 'requests' ? undefined : search.list,
  // The order can also be one of the list of requests. The ones with the most of what the chart shows come first.
  sort: RouteSortSchema.safeParse(search.sort).data ?? search.measure,
  order: search.list === 'requests' ? undefined : search.order,
})
