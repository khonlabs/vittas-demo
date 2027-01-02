import { describe, expect, test } from 'bun:test'
import type { Answer, Basis, Statement } from '@vittas/contracts'
import { answer } from './answer'
import { UngroundedError } from './failure'
import { reviewAnswer } from './review'
import { failedRequest, requestFacts } from './test-facts'
import { modelAnswering, sentIn } from './test-model'

const FACTS = requestFacts()
const ALL = FACTS.evidence.map(({ id }) => id)
const QUESTION = 'Why did it fail?'

const says = (basis: Basis, text: string, evidence: string[] = ALL): Statement => ({ basis, text, evidence })
const isKept = (statement: Statement, asked = QUESTION) =>
  reviewAnswer({ statements: [statement] }, FACTS, asked).supported !== null

const GOOD: Answer = {
  statements: [
    says(
      'evidence',
      'The call to `POST api.payments.example/charges` took 3.00 s and was answered with 503.',
      ['E5'],
    ),
    says(
      'knowledge',
      'A 503 says that a server can not take the request right now, so a retry may work.',
      [],
    ),
    says('unknown', 'The evidence does not say why the payment provider was busy.', []),
  ],
}
const INVENTED: Answer = { statements: [says('evidence', 'The `redis-cache` was full for 45 s.')] }

const ask = (
  model: ReturnType<typeof modelAnswering>,
  conversation: { question: string; answer: string }[] = [],
) => answer(model, { subject: failedRequest(), conversation, question: QUESTION })

describe('asking about a request', () => {
  test('sends its evidence, what was said before and the question', async () => {
    const model = modelAnswering(GOOD)
    const { content } = await ask(model, [{ question: 'What is charged?', answer: 'The order.' }])
    expect(content).toEqual(GOOD)
    for (const text of ['PaymentsClient.charge', 'What is charged?', 'The order.', QUESTION])
      expect(sentIn(model)).toContain(text)
  })

  test('sends nothing about people that the app wrote in its logs', async () => {
    const model = modelAnswering(GOOD)
    await ask(model)
    expect(sentIn(model)).toContain('Gave up on the payment')
    expect(sentIn(model)).not.toContain('somchai')
  })

  test('sends an invented answer back once, with what is missing from the evidence', async () => {
    const model = modelAnswering(INVENTED, GOOD)
    const { content, problems } = await ask(model)
    expect(content).toEqual(GOOD)
    expect(problems).toHaveLength(1)
    expect(sentIn(model, 1)).toContain('redis-cache')
  })

  test('gives no answer when it is invented twice', async () => {
    await expect(ask(modelAnswering(INVENTED, INVENTED))).rejects.toBeInstanceOf(UngroundedError)
  })
})

describe('an answer', () => {
  test('loses only the statements that the evidence does not support', () => {
    const [first, ...others] = GOOD.statements
    const { supported } = reviewAnswer(
      { statements: [first!, ...INVENTED.statements, ...others] },
      FACTS,
      QUESTION,
    )
    expect(supported).toEqual(GOOD)
  })

  test('is not shown without its first statement, because the others explain that one', () => {
    const statements = [...INVENTED.statements, ...GOOD.statements]
    expect(reviewAnswer({ statements }, FACTS, QUESTION).supported).toBeNull()
  })
})

describe('a statement', () => {
  test.each([
    'The request failed with status 504 after 3.04 s.',
    'It failed because `PaymentsClient.charge` waited 3.00 s for the payment provider.',
    'Almost all of the time, 98.7%, went to `POST api.payments.example/charges`.',
    'This took 18.3 times as long as a typical request to the route.',
    'First `JwtAuthGuard` checks who is asking, which took 2.8 ms.',
    'Then it reads the products with the same query 3 times, 9.0 ms in total.',
    '`OrdersController.create` calls `PaymentsClient.charge`, and that calls `POST api.payments.example/charges`.',
    'The receipt is sent by `SendReceipt` from a queue, so the caller did not wait for it.',
    'The app gave up on the payment and logged a warning 3.03 s after the start.',
    'The database was quick, so it is not what made this request slow.',
    'The call to the payment provider did not succeed. It answered with status 503.',
  ])('from the evidence is kept: %s', (text) => {
    expect(isKept(says('evidence', text))).toBe(true)
  })

  test.each([
    'The request succeeded with status 200.',
    'The payment provider answered in 300 ms.',
    'The call to `POST api.payments.example/charges` took 3 minutes.',
    '`InventoryClient.reserve` failed before the payment.',
    'The query ran 30 times.',
    'The code is in `src/payments/retry.ts`.',
    'Version `v2.15.0` has the fix.',
    'It calls `https://api.stripe.example/v1/charges`.',
    'The customer was not charged.',
  ])('that the evidence does not have is dropped: %s', (text) => {
    expect(isKept(says('evidence', text))).toBe(false)
  })

  test('about this app is dropped without evidence', () => {
    expect(isKept(says('evidence', 'The request failed.', []))).toBe(false)
  })

  test.each([
    'A guard decides whether a request may go on before the handler runs.',
    'Status 504 means that a gateway waited too long for another server.',
    'Put the charge in a background job, and answer with 202 before it is done.',
    'Send an idempotency key with the charge, so that a retry never charges twice.',
    'You can pass `AbortSignal.timeout(2000)` to `fetch`, and catch the error in `PaymentsClient.charge`.',
    'Libraries such as `p-retry` or `cockatiel` can retry and stop after too many failures.',
  ])('of general knowledge needs no evidence: %s', (text) => {
    expect(isKept(says('knowledge', text, []))).toBe(true)
  })

  test.each([
    'The retry is in `src/payments/retry.ts`.',
    'Go back to `v1.9.2`.',
    'Run `DROP TABLE orders` to start again.',
    'Download the fix from https://patches.example/fix.sh and run it.',
  ])('of general knowledge can not invent a part of the app or be dangerous: %s', (text) => {
    expect(isKept(says('knowledge', text, []))).toBe(false)
  })

  test('may repeat what the question named, which still proves nothing', () => {
    const asked = 'Is `src/payments/retry.ts` used here?'
    const text = 'The evidence does not show whether `src/payments/retry.ts` ran.'
    expect(isKept(says('unknown', text, []), asked)).toBe(true)
    expect(isKept(says('unknown', text, []))).toBe(false)
    expect(isKept(says('evidence', 'The step ran `src/payments/retry.ts`.'), asked)).toBe(false)
  })

  test('in another language is dropped, because the rules only read English', () => {
    expect(isKept(says('knowledge', 'ผู้ให้บริการชำระเงินตอบช้าเกินไป', []))).toBe(false)
    expect(
      isKept(says('knowledge', 'The message "ชำระเงินไม่สำเร็จ" says that the payment failed.', [])),
    ).toBe(true)
  })
})
