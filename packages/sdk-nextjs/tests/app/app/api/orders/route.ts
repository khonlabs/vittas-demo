import { ZodError } from 'zod'
import { orders } from '../../../lib/orders'

export async function POST(request: Request) {
  try {
    return Response.json(orders.check(await request.json()))
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: 'Check the fields' }, { status: 400 })
    throw error
  }
}
