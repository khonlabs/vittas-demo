import { type RequestsSearch, RequestsSearchSchema, type TrafficSearch } from '~/lib/search'

/** Next to a chart of response times, people look for the slow ones. Otherwise the latest say the most. */
export const usualOrder = ({ measure }: TrafficSearch) => (measure === 'p95' ? 'duration' : 'time')

/** What the list of requests asks for. The page's order can also be one of the list of routes, which is dropped here. */
export function requestsIn(search: TrafficSearch): RequestsSearch {
  const requests = RequestsSearchSchema.parse(search)
  return { ...requests, sort: requests.sort ?? usualOrder(search) }
}
