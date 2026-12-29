import { placeOrder } from './actions'

export const dynamic = 'force-dynamic'

export default function FormPage() {
  return (
    <form action={placeOrder}>
      <input name="item" />
      <button type="submit">Order</button>
    </form>
  )
}
