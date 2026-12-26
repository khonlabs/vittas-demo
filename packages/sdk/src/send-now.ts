import { Worker } from 'node:worker_threads'

export type Delivery = { url: string; headers: Record<string, string>; body: Uint8Array }

/** Runs in a thread of its own, so it cannot use anything from this file */
const SEND = `
const { workerData: { deliveries, done } } = require('node:worker_threads')
const send = ({ url, headers, body }) => fetch(url, { method: 'POST', headers, body }).then((answer) => answer.arrayBuffer())
Promise.allSettled(deliveries.map(send)).then(() => {
  Atomics.store(done, 0, 1)
  Atomics.notify(done, 0)
})`

/**
 * Sends while the process exits, when nothing asynchronous runs any more. Another thread sends, and this one waits for it.
 * The thread starts without the flags, preloads and variables of the app, or it would run the app's own setup again.
 */
export function sendNow(deliveries: Delivery[], timeoutMs: number) {
  if (deliveries.length === 0) return
  const done = new Int32Array(new SharedArrayBuffer(4))
  const thread = new Worker(SEND, {
    eval: true,
    workerData: { deliveries, done },
    execArgv: [],
    env: {},
    stdout: true,
    stderr: true,
  })
  thread.on('error', () => {})
  Atomics.wait(done, 0, 0, timeoutMs)
}
