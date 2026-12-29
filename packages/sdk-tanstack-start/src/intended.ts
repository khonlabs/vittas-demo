/** What the app throws to send the caller elsewhere, such as `redirect()` and any other `Response`, or `notFound()`. Those are answers and not errors. */
export function intendedStatus(thrown: unknown): number | undefined {
  try {
    if (thrown instanceof Response) return thrown.status
    return (thrown as { isNotFound?: unknown } | undefined)?.isNotFound === true ? 404 : undefined
  } catch {
    // It is a Proxy, or has a getter that throws
    return undefined
  }
}
