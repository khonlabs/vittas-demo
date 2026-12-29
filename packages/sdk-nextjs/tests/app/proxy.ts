import { type NextRequest, NextResponse } from 'next/server'

export function proxy({ nextUrl, url }: NextRequest) {
  switch (nextUrl.pathname) {
    case '/denied':
      return new Response('no', { status: 401 })
    case '/rewritten':
      return NextResponse.rewrite(new URL('/orders/9', url))
    case '/proxy-fails':
      throw new Error('The proxy failed')
    default:
      return NextResponse.next({ headers: { 'x-proxy': 'yes' } })
  }
}

export const config = { matcher: ['/denied', '/rewritten', '/proxy-fails', '/orders/:path*'] }
