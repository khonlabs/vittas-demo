/** Attributes in the words of the caller, or with a body or all cookies. Sizes, such as `http.request.body.size`, are fine. */
const PAYLOADS = new Set([
  'http.request.body',
  'http.request.body.content',
  'http.request.cookie',
  'http.request.cookies',
  'http.request.method_original',
  'http.response.body',
  'http.response.body.content',
])

/** Where OpenTelemetry puts each header of HTTP, and each piece of metadata of gRPC, which is the same thing */
const HEADER =
  /^(?:http\.(?:request|response)\.header|rpc(?:\.\w+)?\.(?:request|response)\.metadata)\.(?<name>.+)$/
const SECRET_HEADER = /authorization|cookie|token|secret|password|credential|api[-_]?key/

/**
 * Whether an attribute holds what only the app and its caller may know. Our own SDKs never send these, but other instrumentation can,
 * such as `@elysiajs/opentelemetry`. Only names that are known for this count, because any other was chosen by the app.
 */
export function isPrivate(name: string) {
  const known = name.toLowerCase()
  const header = HEADER.exec(known)?.groups!.name
  return header === undefined ? PAYLOADS.has(known) : SECRET_HEADER.test(header)
}
