import { Worker } from 'node:worker_threads'
import type { Delivery } from './transport'

/** Runs in a thread of its own, so it cannot use anything from this file */
const SEND = `
const { workerData: { deliveries, done } } = require('node:worker_threads')
const send = ({ url, headers, agent, body }) => new Promise((resolve) => {
  const client = require(url.startsWith('https:') ? 'node:https' : 'node:http')
  client
    .request(url, { method: 'POST', headers, agent: new client.Agent(agent) }, (answer) => answer.on('close', resolve).resume())
    .on('error', resolve)
    .end(body)
})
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
