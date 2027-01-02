import { openapi } from '@elysia/openapi'
import { isTooSlow } from '@vittas/clickhouse'
import { Elysia, ElysiaError, HTTPError, problem, ValidationError } from 'elysia'
import { z } from 'zod'
import type { Context } from './context'
import { ForeignOriginError, HttpsNeededError, NotFoundError, TooMuchToReadError } from './errors'
import { account } from './modules/account'
import { aiSettings } from './modules/ai-settings'
import { alerts } from './modules/alerts'
import { assistants } from './modules/assistants'
import { chats } from './modules/chats'
import { connection } from './modules/connection'
import { deploys } from './modules/deploys'
import { destinations } from './modules/destinations'
import { emailSettings } from './modules/email-settings'
import { errors } from './modules/errors'
import { healthChecks } from './modules/health-checks'
import { issues } from './modules/issues'
import { logs } from './modules/logs'
import { metrics } from './modules/metrics'
import { organizations } from './modules/organizations'
import { projects } from './modules/projects'
import { sampling } from './modules/sampling'
import { shares } from './modules/shares'
import { status } from './modules/status'
import { storage } from './modules/storage'
import { telemetry } from './modules/telemetry'
import { transfer } from './modules/transfer'
import { uptime } from './modules/uptime'
import { usage } from './modules/usage'
import { isForeignWrite, isWithoutHttps } from './origin'
import { reasonOf } from './postgres-errors'

/** The whole API of the web app. The client uses the type of this app, so no code is generated and no type is written twice. */
export const createApp = (context: Context) =>
  new Elysia({ prefix: '/api' })
    .onError(Error, ({ error, request }) => {
      // Nothing can have such an ID
      if (error instanceof ValidationError && error.type === 'params') return new NotFoundError()
      if (error instanceof HTTPError || error instanceof ElysiaError) return
      const reason = reasonOf(error)
      if (reason) return reason
      if (isTooSlow(error)) {
        context.log.warn('ClickHouse could not answer a question in time', {
          path: new URL(request.url).pathname,
        })
        return new TooMuchToReadError()
      }
      context.log.error('API request failed', { error })
      return problem(500, {
        detail: 'Something went wrong. Try again. If it keeps failing, check the web log.',
      })
    })
    .onRequest(({ request }) => {
      const { publicUrl } = context
      if (isForeignWrite(request, publicUrl)) throw new ForeignOriginError()
      if (publicUrl && isWithoutHttps(request, publicUrl)) throw new HttpsNeededError(publicUrl)
    })
    .use(
      openapi({
        documentation: { info: { title: 'Vittas API', version: '1' } },
        mapJsonSchema: { zod: z.toJSONSchema },
      }),
    )
    .use(status(context))
    .use(account(context))
    .use(organizations(context))
    .use(aiSettings(context))
    .use(usage(context))
    .use(destinations(context))
    .use(projects(context))
    .use(connection(context))
    .use(healthChecks(context))
    .use(sampling(context))
    .use(telemetry(context))
    .use(logs(context))
    .use(metrics(context))
    .use(errors(context))
    .use(deploys(context))
    .use(issues(context))
    .use(chats(context))
    .use(shares(context))
    .use(uptime(context))
    .use(alerts(context))
    .use(emailSettings(context))
    .use(transfer(context))
    .use(storage(context))
    .use(assistants(context))

export type App = ReturnType<typeof createApp>
