/** What `instrumentation.ts` exports. Next.js has these types too, but not under the same names in every version. */
type RequestInfo = { path: string; method: string; headers: Record<string, string | string[] | undefined> }

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- what it holds differs between versions, and the app has its own type for it
type RequestErrorContext = any

export type Instrumentation = {
  register: () => Promise<void>
  onRequestError: (error: unknown, request: RequestInfo, context: RequestErrorContext) => Promise<void>
}

/** The functions that an app had in `instrumentation.ts` before */
export type InstrumentationHooks = {
  register?: () => unknown
  onRequestError?: (error: unknown, request: RequestInfo, context: RequestErrorContext) => unknown
}
