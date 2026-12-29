import { createFileRoute, notFound, redirect } from '@tanstack/react-router'
import { createServerOnlyFn } from '@tanstack/react-start'
import { setResponseStatus } from '@tanstack/react-start/server'

const setStatus = createServerOnlyFn((status: number) => setResponseStatus(status))

/** What can happen before a page is drawn */
const before: Record<string, () => unknown> = {
  'before-error': () => {
    throw new Error('Nobody can come in')
  },
  'before-redirect': () => {
    throw redirect({ to: '/', statusCode: 302 })
  },
  'before-missing': () => {
    throw notFound()
  },
}
const load: Record<string, () => unknown> = {
  'loader-nothing': () => {
    throw undefined
  },
  'loader-text': () => {
    throw 'Just a text'
  },
  'loader-status': () => {
    setStatus(202)
    return 'accepted'
  },
}

export const Route = createFileRoute('/pages/$name')({
  beforeLoad: function checkAccess({ params }) {
    before[params.name]?.()
  },
  loader: ({ params }) => load[params.name]?.(),
  headers: () => ({ 'cache-control': 'private' }),
  component: () => <p>Loaded</p>,
})
