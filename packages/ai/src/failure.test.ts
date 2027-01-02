import { afterAll, expect, test } from 'bun:test'
import { startAiServer } from '@vittas/testing'
import { APICallError } from 'ai'
import { failureMessage } from './failure'
import { checkConnection } from './model'

/** A model named after a status answers with that status. Any other name is the answer itself. */
const server = startAiServer(({ model }) =>
  Number(model)
    ? Response.json({ error: { message: 'invalid temperature' } }, { status: Number(model) })
    : model,
)
afterAll(() => server.stop())

const connect = (model: string, baseUrl = server.baseUrl) =>
  checkConnection({ provider: 'compatible', model, baseUrl, apiKey: 'secret' }, fetch)

const failureOf = async (attempt: Promise<unknown>) =>
  failureMessage(
    await attempt.then(
      () => null,
      (error) => error,
    ),
  )

test('a model that answers in the required format counts as connected', async () => {
  expect(await connect('{"ready":true}')).toBe(true)
})

test.each([
  '<think>The user wants {ready}.</think>{"ready":true}',
  '```json\n{"ready":true}\n```',
  'Here is the answer:\n\n{"ready":true}\n\nAnything else?',
])('an answer counts when a self-hosted model writes around it: %s', async (model) => {
  expect(await connect(model)).toBe(true)
})

test.each([
  ['401', 'rejected this API key'],
  ['403', 'rejected this API key'],
  ['404', 'Check the model name'],
  ['429', 'quota'],
  ['503', 'having problems'],
  ['400', 'invalid temperature'],
  ['{"answer":1}', 'structured output'],
])('when the provider answers %s, the message mentions "%s"', async (model, message) => {
  expect(await failureOf(connect(model))).toContain(message)
})

test('no server at that address suggests checking the address', async () => {
  expect(await failureOf(connect('any', 'http://127.0.0.1:1/v1'))).toContain('Check the address')
})

test('a server that never stops sending is cut off', async () => {
  const chunk = new Uint8Array(100 * 1024).fill(97)
  let chunks = 0
  const endless = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(chunk)
            // Ends the test when nothing cuts it off
            if (++chunks === 1_000) controller.close()
          },
        }),
      ),
  })
  expect(await failureOf(connect('any', `${endless.url}v1`))).toContain('far more than an answer')
  expect(chunks).toBeLessThan(500)
  await endless.stop(true)
})

test('a bad Google key gives the same advice as other providers', () => {
  const error = new APICallError({
    message: 'API key not valid. Please pass a valid API key.',
    url: 'https://generativelanguage.googleapis.com',
    requestBodyValues: {},
    statusCode: 400,
    responseBody: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
  })
  expect(failureMessage(error)).toContain('rejected this API key')
})

test('what a provider says can be saved, also when it has characters that PostgreSQL refuses', () => {
  const error = new APICallError({
    message: 'invalid \0 temperature',
    url: 'https://ai.example.com',
    requestBodyValues: {},
    statusCode: 400,
  })
  expect(failureMessage(error)).toEndWith('invalid \ufffd temperature')
})

test('a failure of our own system is not blamed on the AI', () => {
  expect(failureMessage(new Error('connection to PostgreSQL lost'))).toBeNull()
})
