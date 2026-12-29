'use client'

import { useState } from 'react'
// Shared code can have an import of the SDK, and must not bring it to the browser
import { orders } from '../../lib/orders'

export function Counter() {
  const [count, setCount] = useState(0)
  return (
    <button type="button" onClick={() => setCount(count + 1)}>
      {typeof orders.find} {count}
    </button>
  )
}
