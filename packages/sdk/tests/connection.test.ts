import { expect, mock, spyOn, test } from 'bun:test'
import { type ExportResult, ExportResultCode } from '@opentelemetry/core'
import { Connection, ReportingExporter, type SignalName } from '../src/connection'

/** A receiver that answers when the test says so */
function slowReceiver() {
  const waiting: ((result: ExportResult) => void)[] = []
  const send = mock((_: unknown[], done: (result: ExportResult) => void) => void waiting.push(done))
  const connection = new Connection('http://receiver')
  const exporter = new ReportingExporter('traces', { export: send, shutdown: async () => {} }, connection)
  return { connection, exporter, send, answer: (code: ExportResultCode) => waiting.shift()?.({ code }) }
}

test('waiting for traces to be sent includes those already on their way', async () => {
  const { exporter, answer } = slowReceiver()
  exporter.export([], () => {})
  let sent = false
  const flushed = exporter.forceFlush().then(() => {
    sent = true
  })
  await Bun.sleep(1)
  expect(sent).toBe(false)
  answer(ExportResultCode.SUCCESS)
  await flushed
})

test('an app that is about to end does not wait for a receiver that has failed, batch after batch', () => {
  const { connection, exporter, send, answer } = slowReceiver()
  exporter.export([], () => {})
  answer(ExportResultCode.FAILED)
  connection.close()
  const done = mock()
  exporter.export([], done)
  expect(done).toHaveBeenCalledWith({ code: ExportResultCode.FAILED })
  expect(send).toHaveBeenCalledTimes(1)
})

/** What the developer reads when these answers come in, one after the other. No code means that nothing answered. */
function warningsAfter(...answers: [signal: SignalName, httpCode?: number | 'ok'][]) {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const connection = new Connection('http://receiver')
    for (const [signal, code] of answers)
      connection.report(
        signal,
        code === 'ok'
          ? { code: ExportResultCode.SUCCESS }
          : { code: ExportResultCode.FAILED, error: Object.assign(new Error('failed'), { code }) },
      )
    return warn.mock.calls.map(([message]) => String(message).replace('[vitthas] ', ''))
  } finally {
    warn.mockRestore()
  }
}

test('a receiver that cannot be reached is reported once, and once more when it works again', () => {
  expect(
    warningsAfter(['traces'], ['logs'], ['traces'], ['metrics'], ['logs', 'ok'], ['traces', 'ok']),
  ).toEqual([
    'Cannot send data to http://receiver. Check that Vitthas is running and the address is right. Your app keeps working as usual.',
    'Sending data works again',
  ])
})

test('a wrong key is one problem for all data, and a receiver without logs is only a problem for logs', () => {
  expect(warningsAfter(['logs', 401], ['traces', 401])).toEqual([
    "The API key is wrong or has been revoked. Find the key on your project's Connect page.",
  ])
  expect(warningsAfter(['logs', 404], ['traces', 'ok'], ['logs', 404], ['traces'])).toEqual([
    'http://receiver answered HTTP 404 instead of accepting logs',
    'Cannot send data to http://receiver. Check that Vitthas is running and the address is right. Your app keeps working as usual.',
  ])
})
