/** What the app throws to send the caller elsewhere, such as `redirect()` and any other `Response`, or `notFound()`. Those are answers and not errors. */
export function intendedStatus(thrown: unknown): number | undefined {
  if (thrown instanceof Response) return thrown.status
  const isNotFound =
    typeof thrown === 'object' && thrown !== null && Reflect.get(thrown, 'isNotFound') === true
  return isNotFound ? 404 : undefined
}
