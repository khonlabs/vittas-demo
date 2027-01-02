import { AskInputSchema, ChatSchema, ChatSubjectSchema } from '@vittas/contracts'
import { Elysia } from 'elysia'
import { z } from 'zod'
import type { Context } from '../context'
import { guards } from '../guards'
import { askAbout, chatOf, clearChat } from '../queries/chats'

const ChatParamsSchema = ChatSubjectSchema.and(z.object({ project: z.string() }))

/** Questions to the AI about one issue or one request. The worker asks it, because an answer can take minutes. */
export const chats = (context: Context) =>
  new Elysia({ name: 'chats', prefix: '/projects/:project/chats' })
    .use(guards(context))
    .get(
      '/:kind/:id',
      { project: true, params: ChatParamsSchema, response: ChatSchema },
      ({ project, params }) => chatOf(context, project, params),
    )
    .post(
      '/:kind/:id',
      { project: true, params: ChatParamsSchema, body: AskInputSchema, response: ChatSchema },
      async ({ project, params, body, user }) => {
        await askAbout(context, project, params, { text: body.question, askedBy: user.id })
        return chatOf(context, project, params)
      },
    )
    .delete(
      '/:kind/:id',
      { project: true, params: ChatParamsSchema },
      async ({ project, params, status }) => {
        await clearChat(context, project, params)
        return status(204)
      },
    )
