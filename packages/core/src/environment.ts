import { UNNAMED_ENVIRONMENT } from '@vittas/semantics'

/** What people call the environment that their users are on, also with something behind it, such as `production-eu` */
const FOR_USERS = /^(?:production|prod|live)(?![a-z])/i

type Place = { service: string; environment: string }

/**
 * The environment to show first, because problems there matter the most. `places` starts with the one that sent data first.
 * Without a known name it is the app that does not name its environment, which people tend to do for the others only.
 *
 * Null for all of them together. An app that does not say where it runs may well run next to the others, such as one in Go
 * behind a gateway that has `NODE_ENV=production`. Nobody would notice that such a service was left out.
 */
export function mainEnvironment(places: Place[]): string | null {
  const names = places.map(({ environment }) => environment)
  const main =
    names.find((name) => FOR_USERS.test(name)) ??
    names.find((name) => name === UNNAMED_ENVIRONMENT) ??
    names[0]
  if (main === undefined) return null
  const shown = new Set(places.flatMap(({ service, environment }) => (environment === main ? service : [])))
  const isLeftOut = places.some(
    ({ service, environment }) =>
      !shown.has(service) && (main === UNNAMED_ENVIRONMENT || environment === UNNAMED_ENVIRONMENT),
  )
  return isLeftOut ? null : main
}
