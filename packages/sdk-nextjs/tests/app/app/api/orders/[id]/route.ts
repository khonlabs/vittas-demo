import { after } from 'next/server'
import { orders } from '../../../../lib/orders'

type Context = { params: Promise<{ id: string }> }

export async function GET(_: Request, { params }: Context) {
  const { id } = await params
  after(() => orders.find(`after ${id}`))
  return Response.json(await orders.find(id), { headers: { 'x-own': 'yes' } })
}

export async function POST(request: Request) {
  return Response.json(await request.json(), { status: 201 })
}
