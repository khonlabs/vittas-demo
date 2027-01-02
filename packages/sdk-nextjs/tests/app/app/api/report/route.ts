import { setTimeout } from 'node:timers/promises'
import { after } from 'next/server'
import { orders } from '../../../lib/orders'

/** Answers at once and then works for longer than the SDK waits for work that begins after a request */
export function GET() {
  after(async () => {
    await setTimeout(6_000)
    await orders.find('reported')
  })
  return Response.json({ isPlanned: true }, { status: 202 })
}
