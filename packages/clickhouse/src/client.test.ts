import { expect, test } from 'bun:test'
import { connectClickHouse, NO_TIME_LIMIT } from './client'

test('storing rows may take far longer than a question, because sending them again only makes a slow database slower', async () => {
  const inserts: string[] = []
  const database = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.url.includes('INSERT')) inserts.push(await request.text())
      await Bun.sleep(600)
      return new Response()
    },
  })
  const options = { url: database.url.origin, username: '', password: '', database: 'vittas' }
  const clickhouse = connectClickHouse(options, { queryMs: 200, insertMs: 10_000 })
  await clickhouse.insertLines('logs', ['{}'])
  expect(inserts).toEqual(['{}'])
  await expect(clickhouse.client.query({ query: 'SELECT 1' })).rejects.toThrow('Timeout')
  await clickhouse.close()
  await database.stop(true)
})

test('a migration waits for as long as the database needs', async () => {
  const database = Bun.serve({
    port: 0,
    async fetch() {
      await Bun.sleep(600)
      return new Response()
    },
  })
  const options = { url: database.url.origin, username: '', password: '', database: 'vittas' }
  const update = { query: 'ALTER TABLE exceptions UPDATE impact = 1 WHERE uncaught' }
  const hurried = connectClickHouse(options, { ...NO_TIME_LIMIT, queryMs: 200 })
  await expect(hurried.client.command(update)).rejects.toThrow('Timeout')
  const patient = connectClickHouse(options, NO_TIME_LIMIT)
  await patient.client.command(update)
  await Promise.all([hurried.close(), patient.close()])
  await database.stop(true)
})
