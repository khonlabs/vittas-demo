import { afterAll, expect, test } from 'bun:test'
import { traceBunClients } from '../src/bun-clients'
import { recordSpans } from './recorder'

traceBunClients()
const recorder = recordSpans()
afterAll(recorder.stop)

test('Bun.sql shows the name of a table, but no value, also none inside of an object', async () => {
  // Nothing listens there, but the statement is known before anything is sent
  const sql = new Bun.SQL('postgres://localhost:1/shop')
  const setting = { key: 'signature', value: 'secret' }
  const [insert] = await recorder.inRequest(() =>
    sql`INSERT INTO ${sql('settings')} (data) VALUES (${setting})`.catch(() => {}),
  )
  expect(insert!.attributes['db.query.text']).toBe('INSERT INTO settings (data) VALUES (?)')
})
