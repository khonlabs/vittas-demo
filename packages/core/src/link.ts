const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** The hostname of an address that never leaves the machine it is used on */
export const isLoopback = (hostname: string) => LOOPBACK.has(hostname)

/** The web app reads URL values as JSON first, so an id that happens to be all digits needs quotes */
function searchValue(value: string) {
  try {
    JSON.parse(value)
    return JSON.stringify(value)
  } catch {
    return value
  }
}

/** A link to a page of the web app, for people who read about it somewhere else */
export function pageLink(webUrl: string, path: string, search: Record<string, string>) {
  const url = new URL(path, webUrl)
  for (const [key, value] of Object.entries(search)) url.searchParams.set(key, searchValue(value))
  return url.href
}
