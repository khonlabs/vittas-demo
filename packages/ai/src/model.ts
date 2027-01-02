import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogle } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { readResponseWithSizeLimit } from '@ai-sdk/provider-utils'
import type { AiConnection } from '@vittas/contracts'
import {
  defaultSettingsMiddleware,
  extractJsonMiddleware,
  extractReasoningMiddleware,
  generateText,
  type LanguageModel,
  type ModelMessage,
  Output,
  wrapLanguageModel,
} from 'ai'
import { z } from 'zod'

/** Includes retries when the provider is down. A model on a CPU takes minutes. */
const ANSWER_TIMEOUT_MS = 10 * 60_000
/** The longest a typical reverse proxy waits. A self-hosted server needs time to load the model at first. */
const CHECK_TIMEOUT_MS = 50_000

// The library's warnings do not follow our log format
globalThis.AI_SDK_LOG_WARNINGS = false

/** Far more than a model writes. A server that never stops sending would fill the memory. */
const MAX_ANSWER_BYTES = 1024 * 1024

/** For a server that a user runs, which can be slow or broken in ways that a provider is not */
const patient = (send: typeof fetch) =>
  (async (input, init) => {
    // Bun closes a connection after 5 silent minutes, but a model on a CPU can think longer. `ANSWER_TIMEOUT_MS` is the limit instead.
    const response = await send(input, { ...init, timeout: false })
    const answer = await readResponseWithSizeLimit({
      response,
      url: response.url,
      maxBytes: MAX_ANSWER_BYTES,
    })
    return new Response(answer, response)
  }) as typeof fetch

/** What a model writes around its answer when its server does not force the format: an introduction or a code fence */
const jsonIn = (text: string) => {
  const [start, end] = [text.indexOf('{'), text.lastIndexOf('}')]
  return start >= 0 && end > start ? text.slice(start, end + 1) : text
}

/** `send` decides which addresses a self-hosted model can have, see `outbound` */
export function connectModel(
  { provider, model, apiKey, baseUrl }: AiConnection,
  send: typeof fetch,
): LanguageModel {
  const key = apiKey ?? undefined
  switch (provider) {
    case 'anthropic':
      return wrapLanguageModel({
        model: createAnthropic({ apiKey: key })(model),
        middleware: defaultSettingsMiddleware({
          settings: {
            // This API always needs a limit, and the default for models the library does not know is too short
            maxOutputTokens: 16_000,
            // Evidence can contain words such as SQL injection that a filter refuses. Those go to a fallback model.
            providerOptions: { anthropic: { fallbacks: 'default' } },
          },
        }),
      })
    case 'openai':
      return createOpenAI({ apiKey: key })(model)
    case 'google':
      return createGoogle({ apiKey: key })(model)
    case 'compatible':
      return wrapLanguageModel({
        model: createOpenAICompatible({
          name: 'compatible',
          baseURL: baseUrl ?? '',
          apiKey: key,
          supportsStructuredOutputs: true,
          fetch: patient(send),
        })(model),
        // Not every server separates what the model thinks from what it answers
        middleware: [
          extractJsonMiddleware({ transform: jsonIn }),
          extractReasoningMiddleware({ tagName: 'think' }),
        ],
      })
  }
}

type Question<T> = {
  instructions: string
  messages: ModelMessage[]
  schema: z.ZodType<T>
  signal: AbortSignal | undefined
}

/** Always returns an answer that matches the schema, or throws */
export const ask = <T>(model: LanguageModel, { instructions, messages, schema, signal }: Question<T>) =>
  generateText({
    model,
    instructions,
    messages,
    output: Output.object({ schema }),
    abortSignal: signal,
    timeout: ANSWER_TIMEOUT_MS,
  })

/** One real call that proves the key, the model name and schema answers all work */
export async function checkConnection(connection: AiConnection, send: typeof fetch) {
  const { output } = await generateText({
    model: connectModel(connection, send),
    prompt: 'Set ready to true',
    output: Output.object({ schema: z.object({ ready: z.boolean() }) }),
    timeout: CHECK_TIMEOUT_MS,
    maxRetries: 0,
  })
  return output.ready
}
