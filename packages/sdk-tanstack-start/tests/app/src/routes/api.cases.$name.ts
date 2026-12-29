import { createFileRoute } from '@tanstack/react-router'
import { createMiddleware } from '@tanstack/react-start'
import { setResponseHeader } from '@tanstack/react-start/server'
import { pause } from '../server/pause'

const refuse = createMiddleware().server(({ next, request }) =>
  request.headers.has('x-refused') ? new Response('Refused', { status: 403 }) : next(),
)

/** What a handler of a server route can do besides returning a plain answer */
const cases: Record<string, () => Response | Promise<Response>> = {
  status: () => new Response(null, { status: 204 }),
  header: () => {
    setResponseHeader('x-own', 'yes')
    return new Response('With a header')
  },
  cookies: () =>
    new Response('Two', {
      headers: [
        ['set-cookie', 'a=1'],
        ['set-cookie', 'b=2'],
      ],
    }),
  thrown: () => {
    throw new Response('Thrown', { status: 409 })
  },
  text: () => {
    throw 'Just a text'
  },
  nothing: () => {
    throw undefined
  },
  cause: () => {
    throw new Error('The order was not saved', { cause: new Error('The database is full') })
  },
  redirect: () => Response.redirect('http://localhost/elsewhere', 303),
  slow: async () => {
    await pause(1_500)
    return new Response('Too late')
  },
  behind: () => {
    void pause(20).then(() => console.log('after the answer'))
    return new Response('Work goes on')
  },
}

export const Route = createFileRoute('/api/cases/$name')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: { middleware: [refuse], handler: ({ params }) => cases[params.name]!() },
        POST: undefined,
        ANY: ({ request }) => new Response(request.method),
      }),
  },
})
