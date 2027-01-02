import { type Recipient, sendNotice } from '@vittas/alerts'
import {
  type CurrentUser,
  DestinationInputSchema,
  DestinationSchema,
  DestinationsSchema,
  EmailSetting,
} from '@vittas/contracts'
import { ownedByOperator } from '@vittas/postgres'
import { outbound } from '@vittas/runtime'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { NotFoundError, TooManyTestsError } from '../errors'
import { guards } from '../guards'
import { createLimit } from '../limit'
import {
  addDestination,
  deleteDestination,
  listDestinations,
  updateDestination,
} from '../queries/destinations'
import { confirmDelivery, sampleNotice } from '../sample-message'

const HOUR = 60 * 60_000

const DestinationParamsSchema = z.object({ organization: z.string(), destination: z.uuid() })

/** Where the messages of an organization go. Rules and the monthly limit choose from these, so everyone in the team uses the same ones. */
export const destinations = (context: Context) => {
  const { postgres, settings, publicUrl } = context
  // Anyone who signs up can enter any address, so a stranger must not get many messages from here
  const waitForSender = createLimit(30, HOUR)
  const waitForReceiver = createLimit(10, HOUR)

  type Test = { organizationId: string; user: CurrentUser; recipient: Recipient }

  async function sendTest({ organizationId, user, recipient }: Test) {
    // A test that the sender may not send doesn't count for who would get it
    const waitMs = waitForSender(user.id) || waitForReceiver(recipient.target)
    if (waitMs > 0) throw new TooManyTestsError(waitMs)
    const [email, isTrusted, project] = await Promise.all([
      settings.read(EmailSetting),
      ownedByOperator(postgres, organizationId),
      postgres.query.project.findFirst({
        where: { organizationId },
        // PostgreSQL puts nulls first here, so a real project comes before sample data
        orderBy: { sample: 'desc', createdAt: 'asc' },
        columns: { slug: true, name: true },
      }),
    ])
    await confirmDelivery(
      context,
      sendNotice(recipient, crypto.randomUUID(), sampleNotice(project), {
        email,
        publicUrl,
        fetch: outbound(isTrusted),
      }),
    )
  }

  return (
    new Elysia({ name: 'destinations', prefix: '/organizations/:organization/destinations' })
      .use(guards(context))
      .get('/', { organization: 'admin', response: DestinationsSchema }, async ({ organizationId }) => {
        const [found, email] = await Promise.all([
          listDestinations(postgres, organizationId),
          settings.read(EmailSetting),
        ])
        return { ...found, canEmail: email !== null }
      })
      .post(
        '/',
        { organization: 'admin', body: DestinationInputSchema, response: DestinationSchema },
        ({ organizationId, user, body }) =>
          addDestination(postgres, { organizationId, userId: user.id }, body),
      )
      // Before it is saved, so people know that it works
      .post(
        '/test',
        { organization: 'admin', atMost: 10, body: DestinationInputSchema },
        async ({ organizationId, user, body: { kind, target }, status }) => {
          await sendTest({ organizationId, user, recipient: { channel: kind, target } })
          return status(204)
        },
      )
      .post(
        '/:destination/test',
        { organization: 'admin', atMost: 10, params: DestinationParamsSchema },
        async ({ organizationId, user, params, status }) => {
          const found = await postgres.query.destination.findFirst({
            where: { id: params.destination, organizationId },
            with: { organization: { columns: { name: true } } },
          })
          if (!found) throw new NotFoundError()
          const { kind, target, organization } = found
          await sendTest({
            organizationId,
            user,
            // A test for everyone only goes to the person who sends it, so nobody else is disturbed
            recipient:
              kind === 'everyone'
                ? { channel: 'email', target: user.email, everyoneIn: organization.name }
                : { channel: kind, target: target! },
          })
          return status(204)
        },
      )
      .put(
        '/:destination',
        { organization: 'admin', params: DestinationParamsSchema, body: DestinationInputSchema },
        async ({ organizationId, params, body, status }) => {
          await updateDestination(postgres, organizationId, params.destination, body)
          return status(204)
        },
      )
      .delete(
        '/:destination',
        { organization: 'admin', params: DestinationParamsSchema },
        async ({ organizationId, params, status }) => {
          await deleteDestination(postgres, organizationId, params.destination)
          return status(204)
        },
      )
  )
}
