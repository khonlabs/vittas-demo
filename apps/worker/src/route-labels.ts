import { type ClickHouse, longList } from '@vittas/clickhouse'
import { routeLabel } from '@vittas/core'

/** What people call each route, such as POST /orders, by its ID */
export async function routeLabelsOf({ query }: ClickHouse, projectId: string, routeIds: string[]) {
  if (routeIds.length === 0) return new Map<string, string>()
  const routes = await query
    .table('request_stats_1m')
    .select(['route_id', 'method', 'route'])
    .where('project_id', 'eq', projectId)
    .where(longList('route_id', 'in', [...new Set(routeIds)]))
    .groupBy(['route_id', 'method', 'route'])
    .execute()
  return new Map(routes.map(({ route_id, method, route }) => [route_id, routeLabel({ method, path: route })]))
}
