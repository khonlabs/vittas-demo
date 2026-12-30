import { serve } from '@hono/node-server'
import { vittas } from '@vittas/hono'
import { Hono } from 'hono'
import { TrieRouter } from 'hono/router/trie-router'

const app = vittas(new Hono({ router: new TrieRouter() }))
app.use(async function checkSession(_, next) {
  await next()
})
app.get('/', function showHome(c) {
  return c.json(names)
})

/** The functions of the last request, as a library such as Sentry finds them */
let names: string[] = []
const { match } = app.router
Object.defineProperty(app.router, 'match', {
  value: (method: string, path: string) => {
    const result = match(method, path)
    names = result[0].map(([[handler]]) => (handler as { name: string }).name)
    return result
  },
})

serve({ fetch: app.fetch, port: Number(process.env.PORT) }, () => console.log('listening'))
