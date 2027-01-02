import { MockLanguageModelV4 } from 'ai/test'

type Written = { text: string; finishReason?: 'stop' | 'length' }

/** A model that writes these texts in order */
export const modelWriting = (...answers: Written[]) =>
  new MockLanguageModelV4({
    doGenerate: answers.map(({ text, finishReason = 'stop' }) => ({
      content: [{ type: 'text', text }],
      finishReason: { unified: finishReason, raw: finishReason },
      usage: {
        inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 50, text: 50, reasoning: 0 },
      },
      warnings: [],
    })),
  })

export const modelAnswering = <Content>(...answers: Content[]) =>
  modelWriting(...answers.map((answer) => ({ text: JSON.stringify(answer) })))

/** Everything that the model was sent in one call */
export const sentIn = (model: MockLanguageModelV4, call = 0) =>
  JSON.stringify(model.doGenerateCalls[call]!.prompt)
