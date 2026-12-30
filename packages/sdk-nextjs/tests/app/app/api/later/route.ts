import { after } from 'next/server'

/** Fails twice after the answer, in work that Next.js knows of and in work that nobody waits for */
export function GET() {
  after(() => {
    throw new Error('no mail')
  })
  void Promise.resolve().then(() => {
    throw new Error('nobody waits')
  })
  return Response.json({})
}
