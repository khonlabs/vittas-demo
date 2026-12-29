import { wait } from '../../../lib/orders'

export const dynamic = 'force-dynamic'

export function GET() {
  const parts = ['one ', 'two ', 'three']
  return new Response(
    new ReadableStream({
      async pull(controller) {
        await wait(5)
        const part = parts.shift()
        if (part) controller.enqueue(new TextEncoder().encode(part))
        else controller.close()
      },
    }),
  )
}
