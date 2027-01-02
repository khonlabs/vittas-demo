import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { SWITCHING_PROTOCOLS } from '@vittas/semantics'
import { statusIn } from './node-answers'
import { isMeasured, openRequest } from './node-request-span'
import { safely } from './safely'
import { type AnyFunction, wrapFunction, wrapMethod } from './wrap-function'

const WRITING = ['write', 'end'] as const

/** Hears what goes out first on a connection. Every message of a WebSocket goes out there too, so nothing of ours stays in front of those. */
function onFirstWrite(socket: Duplex, hear: (written: unknown) => void) {
  const wrappers = WRITING.map((method) => {
    const own = Object.getOwnPropertyDescriptor(socket, method)
    const wrapper = wrapFunction(socket[method] as AnyFunction, (call, [written]) => {
      safely(() => {
        for (const takeOff of wrappers) takeOff()
        hear(written)
      })
      return call()
    })
    Object.defineProperty(socket, method, { value: wrapper, configurable: true, writable: true })
    return () => {
      // Someone else can have put a wrapper around this one
      if (socket[method] !== wrapper) return
      if (own) Object.defineProperty(socket, method, own)
      else Reflect.deleteProperty(socket, method)
    }
  })
}

/** What to do when the connection of a request becomes a WebSocket */
const waiting = new WeakMap<object, () => void>()

type Sockets = { WebSocketServer: { prototype: { completeUpgrade: AnyFunction } } }

/** Bun puts a `ws` of its own in place of the library, and that one answers where nobody can hear it */
function listenToSocketsOfBun() {
  if (!process.versions.bun) return
  const { WebSocketServer } = process.getBuiltinModule('ws') as unknown as Sockets
  wrapMethod(WebSocketServer.prototype, 'completeUpgrade', (original) =>
    wrapFunction(original, (call, args) => {
      const request = args.find((argument) => waiting.has(argument))
      const done = args.at(-1) as AnyFunction
      if (!request) return call()
      return call([
        ...args.slice(0, -1),
        (...accepted: unknown[]) => {
          safely(() => waiting.get(request)?.())
          return done(...accepted)
        },
      ])
    }),
  )
}

/** The answer comes as text or as bytes */
const headOf = (written: unknown) =>
  ArrayBuffer.isView(written)
    ? Buffer.from(written.buffer, written.byteOffset, written.byteLength).toString('latin1', 0, 20)
    : String(written)

/** Follows a request for another protocol, such as a WebSocket, until its connection is closed. What answers it writes to the connection itself. */
export function watchUpgrade(scheme: string, request: IncomingMessage, socket: Duplex) {
  if (waiting.has(request) || !isMeasured(request)) return undefined
  safely(listenToSocketsOfBun)
  const { inside, start, end } = openRequest(scheme, request)
  let status: number | undefined
  function answer(sent: number | undefined) {
    status ??= sent
    start.sendHeaders()
  }
  waiting.set(request, () => answer(SWITCHING_PROTOCOLS))
  onFirstWrite(socket, (written) => answer(statusIn(headOf(written))))
  socket.once('close', () => safely(() => end({ status })))
  return inside
}
