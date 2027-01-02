import { parse } from 'graphql'

type Order = { id: string; total: number }

export class OrderService {
  async create(id: string) {
    await Promise.resolve()
    return await this.#save({ id, total: 5 })
  }

  async #save(order: Order) {
    if (order.total < 10) throw new Error('The card was declined')
    return order
  }

  search(query: string) {
    return parse(query)
  }
}

export const refundOrder = async (id: string) => {
  const missing = undefined as unknown as Order
  return missing.total + id.length
}

export function connect() {
  throw new Error('No value for DATABASE_URL')
}
