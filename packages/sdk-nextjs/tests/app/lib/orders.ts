import { counter, traceService } from '@vittas/nextjs'

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const placed = counter('orders.placed')

async function find(id: string) {
  await wait(2)
  if (id === 'broken') throw new Error('The order is broken')
  return { id, amount: 5 }
}

async function place(item: FormDataEntryValue | null) {
  await wait(2)
  if (item === 'bad') throw new Error('Nobody sells this')
  placed.add(1)
  return { id: '8', amount: 1 }
}

export const orders = traceService({ find, place }, 'orders')
