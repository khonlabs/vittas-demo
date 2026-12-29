import { notFound, redirect } from '@tanstack/react-router'
import { createMiddleware, createServerFn } from '@tanstack/react-start'
import { traceService } from '@vittas/tanstack-start'
import { z } from 'zod'
import { pause } from './pause'

export const orders = traceService(
  {
    async find(id: number) {
      await pause(2)
      return { id, total: id * 100 }
    },
  },
  'orders',
)

const guard = createMiddleware({ type: 'function' }).server(async function checkAccess({ next }) {
  return next({ context: { canPay: true } })
})

export const getOrder = createServerFn()
  .middleware([guard])
  .validator(z.object({ id: z.number().max(1_000) }))
  .handler(({ data }) => {
    if (data.id === 404) throw notFound()
    if (data.id === 301) throw redirect({ to: '/' })
    if (data.id === 500) throw new Error('The order table is locked')
    return orders.find(data.id)
  })

export const payOrder = createServerFn({ method: 'POST' })
  .validator((input: { id: number }) => input)
  .handler(async ({ data }) => {
    const order = await getOrder({ data: { id: data.id } })
    console.log('paid', order.id)
    return { paid: order.total }
  })
