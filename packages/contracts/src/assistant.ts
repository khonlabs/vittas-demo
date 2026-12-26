import { z } from 'zod'

/*
 * An AI assistant is an app such as Claude or ChatGPT that reads Vitthas for one user, over MCP.
 * It is not the AI that writes explanations. Vitthas asks that one, and it has a setting of its own in `ai-setting.ts`.
 */

/** What an assistant says about itself */
const AssistantIdentitySchema = z.object({
  name: z.string(),
  /** The website that confirms the name. Null when nobody does, so it could be any app. */
  website: z.string().nullable(),
})
export type AssistantIdentity = z.infer<typeof AssistantIdentitySchema>

/** Ids of the organizations that an assistant can read. One that can read nothing has no reason to be connected. */
const ReadableOrganizationsSchema = z.array(z.uuid()).min(1, 'Choose at least one organization')

export const AssistantSchema = AssistantIdentitySchema.extend({
  id: z.string(),
  connectedAt: z.number(),
  /** Empty after the user left every organization they chose */
  organizations: z.array(z.string()),
})
export type Assistant = z.infer<typeof AssistantSchema>

export const UpdateAssistantInputSchema = z.object({ organizations: ReadableOrganizationsSchema })
export type UpdateAssistantInput = z.infer<typeof UpdateAssistantInputSchema>

export const AssistantsSchema = z.object({
  /** What to enter in the assistant. Null when the address of this system can't be used for OAuth. */
  address: z.string().nullable(),
  connected: z.array(AssistantSchema),
})
export type Assistants = z.infer<typeof AssistantsSchema>

/** An assistant that is waiting for the user to allow it */
export const AssistantRequestSchema = AssistantIdentitySchema.extend({
  /** The website that receives the access. Null when it is an app on the user's own device, and any app there can claim to be this one. */
  returnsTo: z.string().nullable(),
  /** What is chosen when the page opens: the same as the last time, or everything the user can read */
  organizations: z.array(z.string()),
})
export type AssistantRequest = z.infer<typeof AssistantRequestSchema>

export const AssistantAnswerInputSchema = z.object({
  /** The signed request, exactly as the page received it */
  request: z.string(),
  /** What the assistant may read. Null refuses it. */
  organizations: ReadableOrganizationsSchema.nullable(),
})
export type AssistantAnswerInput = z.infer<typeof AssistantAnswerInputSchema>

/** Where the browser goes next, which is back to the assistant */
export const AssistantAnswerSchema = z.object({ url: z.string() })
