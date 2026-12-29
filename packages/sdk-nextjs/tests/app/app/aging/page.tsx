import { wait } from '../../lib/orders'

export const revalidate = 1

/** Fine in the build, and fails whenever it is made again */
export default async function AgingPage() {
  await wait(50)
  if (process.env.NEXT_PHASE !== 'phase-production-build') throw new Error('The new page is broken')
  return <p>From the build</p>
}
