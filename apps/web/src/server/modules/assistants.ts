import {
  AssistantAnswerInputSchema,
  AssistantAnswerSchema,
  AssistantRequestSchema,
  AssistantsSchema,
} from '@vitthas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import {
  answerAssistantRequest,
  disconnectAssistant,
  listAssistants,
  previewAssistantRequest,
} from '../queries/assistants'

const ALLOW_PAGE = '/assistants/allow'

/** The router of the web app reorders and reformats a query, which breaks its signature. So pages get it as one opaque value. */
const allowPageFor = (request: Request) =>
  `${ALLOW_PAGE}?${new URLSearchParams({ request: new URL(request.url).search.slice(1) })}`

/** AI assistants that a user connected, and the steps between the assistant's request and the user's answer. */
export const assistants = (context: Context) => {
  const { postgres, mcpUrl } = context
  return (
    new Elysia({ name: 'assistants' })
      .use(guards(context))
      .get('/assistants', { user: true, response: AssistantsSchema }, async ({ user }) => ({
        address: mcpUrl ?? null,
        connected: await listAssistants(postgres, user.id),
      }))
      .delete(
        '/assistants/:assistant',
        { user: true, params: z.object({ assistant: z.uuid() }) },
        async ({ user, params, status }) => {
          await disconnectAssistant(postgres, user.id, params.assistant)
          return status(204)
        },
      )
      // Also reached by people who are signed in, when the assistant wants them to confirm who they are
      .get('/assistant-requests/sign-in', { detail: { hide: true } }, ({ request, redirect }) =>
        redirect(`/login?${new URLSearchParams({ next: allowPageFor(request), again: 'true' })}`),
      )
      .get('/assistant-requests/consent', { detail: { hide: true } }, ({ request, redirect }) =>
        redirect(allowPageFor(request)),
      )
      .get(
        '/assistant-requests',
        { user: true, query: z.object({ request: z.string() }), response: AssistantRequestSchema },
        ({ query }) => previewAssistantRequest(context, query.request),
      )
      .post(
        '/assistant-requests',
        { user: true, body: AssistantAnswerInputSchema, response: AssistantAnswerSchema },
        ({ request, body }) => answerAssistantRequest(context, request.headers, body),
      )
  )
}
