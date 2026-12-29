export const dynamic = 'force-dynamic'

/** What a client of another service throws. Next.js answers it with 500, whatever its status is. */
export function GET() {
  throw Object.assign(new Error('The bank said no'), { status: 404 })
}
