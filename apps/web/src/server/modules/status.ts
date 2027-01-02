import { HealthSchema, StatusSchema } from '@vittas/contracts'
import { Elysia } from 'elysia'
import type { Context } from '../context'
import { guards } from '../guards'

/** Whether Vittas itself works. `/live` is for Docker, `/health` for a monitor, and `/status` for the pages. */
export const status = (context: Context) =>
  new Elysia({ name: 'status' })
    .use(guards(context))
    // Says nothing about the databases. Proxies take away a container that Docker calls unhealthy, and with it the page that says what is wrong.
    .get('/live', () => ({}))
    .get('/health', { response: { 200: HealthSchema, 503: HealthSchema } }, async ({ status }) => {
      const { failing } = await context.selfCheck()
      return status(failing.length > 0 ? 503 : 200, { failing })
    })
    .get('/status', { user: true, response: StatusSchema }, async ({ user }) => {
      const { late, isDiskFull } = await context.selfCheck()
      // Errors can name what belongs to others
      return { isDiskFull, late: user.isOperator ? late : late.map((job) => ({ ...job, error: null })) }
    })
