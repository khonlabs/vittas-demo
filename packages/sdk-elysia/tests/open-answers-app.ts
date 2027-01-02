import { node } from '@elysiajs/node'
import { vittas } from '@vittas/elysia'
import { answers, LINES, parts } from '@vittas/testing/open-answers-app'
import { Elysia } from 'elysia'

new Elysia({ adapter: typeof Bun === 'undefined' ? node() : undefined })
  .use(vittas())
  .get('/events', answers.events)
  .post('/tools', answers.tools)
  .post('/words', async function* ({ set }) {
    set.headers['content-type'] = LINES
    yield* parts()
  })
  .get('/silence', answers.silence)
  .get('/export', answers.export)
  .get('/broken', answers.broken)
  .get('/order', () => ({ id: 1 }))
  .post('/order', () => ({ id: 1 }))
  .ws('/chat', { message() {} })
  .listen(Number(process.env.PORT), () => console.log('listening'))
