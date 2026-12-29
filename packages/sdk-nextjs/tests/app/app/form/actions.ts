'use server'

import { redirect } from 'next/navigation'
import { orders } from '../../lib/orders'

export async function placeOrder(form: FormData) {
  await orders.place(form.get('item'))
  if (form.get('item') === 'go') redirect('/static')
}
