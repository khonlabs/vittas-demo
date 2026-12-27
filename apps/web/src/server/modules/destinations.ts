import { type Recipient, sendNotice } from '@vittas/alerts'
import {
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
import { NotFoundError } from '../errors'
import { guards } from '../guards'
import {
  addDestination,
  deleteDestination,
  listDestinations,
  updateDestination,
} from '../queries/destinations'
import { confirmDelivery, sampleNotice } from '../sample-message'

const DestinationParamsSchema = z.object({ organization: z.string(), destination: z.uuid() })

/** Where the messages of an organization go. Rules and the monthly limit choose from these, so everyone in the team uses the same ones. */
export const destinations = (context: Context) => {
  const { postgres, settings, publicUrl } = context

  async function sendTest(organizationId: string, recipient: Recipient) {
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
        { organization: 'admin', body: DestinationInputSchema },
        async ({ organizationId, body: { kind, target }, status }) => {
          await sendTest(organizationId, { channel: kind, target })
          return status(204)
        },
      )
      .post(
        '/:destination/test',
        { organization: 'admin', params: DestinationParamsSchema },
        async ({ organizationId, user, params, status }) => {
          const found = await postgres.query.destination.findFirst({
            where: { id: params.destination, organizationId },
            with: { organization: { columns: { name: true } } },
          })
          if (!found) throw new NotFoundError()
          const { kind, target, organization } = found
          await sendTest(
            organizationId,
            // A test for everyone only goes to the person who sends it, so nobody else is disturbed
            kind === 'everyone'
              ? { channel: 'email', target: user.email, everyoneIn: organization.name }
              : { channel: kind, target: target! },
          )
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
