import { afterAll, describe, expect, test } from 'bun:test'
import Joi from 'joi'
import * as v from 'valibot'
import * as yup from 'yup'
import { z } from 'zod'
import { startStep } from '../src/step'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)

/** What the step says after the app answered 400 because of this error */
async function invalidOf(error: unknown, answeredWith = 400) {
  const [span] = await recorder.inRequest(() =>
    startStep({ name: 'validate', layer: 'pipe', native: 'test' })!.end(error, undefined, answeredWith),
  )
  return span!.attributes['fw.invalid']
}

const thrownBy = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('The validator accepted it')
}

const ORDER = { amount: 'my secret', items: [{ price: 1 }, { price: 'my secret' }], mySecretField: 1 }

describe('a rejected request says which fields broke which rule, without their values', () => {
  test('from Zod', async () => {
    const schema = z.strictObject({
      amount: z.number(),
      items: z.array(z.object({ price: z.number() })),
      email: z.string().optional(),
    })
    expect(await invalidOf(thrownBy(() => schema.parse(ORDER)))).toBe(
      'amount: Expected number\nitems.*.price: Expected number\nundeclared field',
    )
  })

  test('from Valibot', async () => {
    const schema = v.object({
      amount: v.number(),
      items: v.array(v.object({ price: v.number() })),
      email: v.pipe(v.string(), v.email()),
    })
    expect(await invalidOf(thrownBy(() => v.parse(schema, { ...ORDER, email: 'my secret' })))).toBe(
      'amount: Expected number\nitems.*.price: Expected number\nemail: email',
    )
  })

  test('from Joi', async () => {
    const schema = Joi.object({
      amount: Joi.number(),
      items: Joi.array().items(Joi.object({ price: Joi.number() })),
    })
    const { error } = schema.validate(ORDER, { abortEarly: false })
    expect(await invalidOf(error)).toBe('amount: number.base\nitems.*.price: number.base\nundeclared field')
  })

  test('from Yup', async () => {
    const schema = yup.object({
      amount: yup.number().required(),
      items: yup.array().of(yup.object({ price: yup.number().required() })),
    })
    const error = thrownBy(() => schema.validateSync(ORDER, { abortEarly: false }))
    expect(await invalidOf(error)).toBe('amount: typeError\nitems.*.price: typeError')
  })

  test('from Ajv in Fastify and from express-openapi-validator', async () => {
    const fastify = Object.assign(new Error('body/amount must be number'), {
      validationContext: 'body',
      validation: [
        { instancePath: '/amount', keyword: 'type', params: { type: 'number' } },
        { instancePath: '', keyword: 'required', params: { missingProperty: 'items' } },
        { instancePath: '', keyword: 'additionalProperties', params: { additionalProperty: 'mySecret' } },
      ],
    })
    expect(await invalidOf(fastify)).toBe(
      'body.amount: Expected number\nbody.items: required\nbody: undeclared field',
    )
    const openapi = Object.assign(new Error('request/body/amount must be number'), {
      status: 400,
      errors: [{ path: '/body/amount', errorCode: 'type.openapi.validation', message: 'must be number' }],
    })
    expect(await invalidOf(openapi)).toBe('body.amount: type')
  })
})

test('a long list with the same mistake in every item is one line, and there are 20 lines at most', async () => {
  const list = z.array(z.number())
  expect(await invalidOf(list.safeParse(Array(50).fill('x')).error)).toBe('*: Expected number')
  const wide = z.object(Object.fromEntries(Array.from({ length: 50 }, (_, id) => [`field${id}`, z.number()])))
  expect(String(await invalidOf(wide.safeParse({}).error)).split('\n')).toHaveLength(20)
})

test('only a rejection says it, because data of the app itself that is wrong is an error like any other', async () => {
  const { error } = z.object({ amount: z.number() }).safeParse({})
  expect(await invalidOf(error, 500)).toBeUndefined()
  expect(await invalidOf(new Error('no'), 400)).toBeUndefined()
})
