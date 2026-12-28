import { setImmediate } from 'node:timers'
import { type Context, SpanKind } from '@opentelemetry/api'
import { now } from './clock'
import { endWhenSettled } from './promises'
import { safely } from './safely'
import { describeEntry, NOTABLE_MS, startJob, startStep, type Step, type StepOptions } from './step'
import { type AnyFunction, type Measured, traceFunction } from './wrap-function'

type Path = { key: string | number; prev?: Path }

/** The part of `GraphQLResolveInfo` that says which operation a resolver works for */
type ResolveInfo = {
  fieldName: string
  path: Path
  operation: { operation: string; name?: { value: string } }
  /** A new object for every time that an operation runs, and the same one for all of its resolvers. Not every server has it. */
  variableValues?: object
}

const isResolveInfo = (value: unknown): value is ResolveInfo =>
  typeof value === 'object' &&
  value !== null &&
  'fieldName' in value &&
  'operation' in value &&
  'path' in value

const rootOf = (path: Path): Path => (path.prev ? rootOf(path.prev) : path)

/** Every operation has the same URL, so it is known by its name. One without a name is known by the field it asks for. */
function describeOperation({ fieldName, path, operation }: ResolveInfo) {
  const type = operation.operation
  const name = operation.name?.value ?? (path.prev ? String(rootOf(path).key) : fieldName)
  return {
    name: `${type} ${name}`,
    attributes: { 'graphql.operation.type': type, 'graphql.operation.name': name },
  }
}

/**
 * An operation that did not come with an HTTP request, such as one over a WebSocket or an event of a subscription.
 * Nothing says when it is over, so it ends with the last resolver.
 */
class Operation {
  readonly #job: Step
  #active = 0

  constructor(job: Step) {
    this.#job = job
  }

  start(options: StepOptions) {
    const step = this.#job.run(() => startStep(options))
    if (step) this.#active++
    return step
  }

  leave() {
    if (--this.#active > 0) return
    const endedAt = now()
    // The fields of what it returned start before this
    setImmediate(() => this.#active === 0 && this.#job.end(undefined, endedAt))
  }
}

const operations = new WeakMap<object, Operation>()

function operationOf(info: ResolveInfo) {
  const run = info.variableValues ?? info
  const known = operations.get(run)
  if (known) return known
  const kind = info.operation.operation === 'subscription' ? SpanKind.CONSUMER : SpanKind.SERVER
  const job = startJob({ ...describeOperation(info), native: 'GraphQL operation', kind })
  const operation = job && new Operation(job)
  if (operation) operations.set(run, operation)
  return operation
}

let turn = {}
let isTurnWatched = false

/** Changes when Node.js has looked for answers from outside, so work that ends in the turn in which it started has waited for nothing */
function currentTurn() {
  if (!isTurnWatched) {
    isTurnWatched = true
    setImmediate(() => {
      turn = {}
      isTurnWatched = false
    })
  }
  return turn
}

/** One call of a resolver */
class FieldStep implements Measured {
  readonly context: Context
  readonly #step: Step
  readonly #turn = currentTurn()
  #operation: Operation | undefined
  #returnedAt: number | undefined

  constructor(step: Step, operation?: Operation) {
    this.context = step.context
    this.#step = step
    this.#operation = operation
  }

  run<T>(fn: () => T) {
    return this.#step.run(fn)
  }

  returned() {
    this.#returnedAt = now()
  }

  /** The fields of a long list start together and end together, and each one would seem to take as long as all of them */
  end(error?: unknown, endedAt?: number) {
    const hasWaited = this.#turn !== currentTurn()
    this.#step.end(error, endedAt ?? (hasWaited ? undefined : this.#returnedAt))
    this.#operation?.leave()
    this.#operation = undefined
  }
}

function startField(options: StepOptions, info: ResolveInfo | undefined) {
  const step = startStep(options)
  if (step) {
    if (info && !info.path.prev) describeEntry(describeOperation(info))
    return new FieldStep(step)
  }
  const operation = info && operationOf(info)
  const inOperation = operation?.start(options)
  return inOperation && new FieldStep(inOperation, operation)
}

type Field = { resolve?: AnyFunction }
type ObjectType = { getFields: () => Record<string, Field> }

/** The part of `GraphQLSchema` that is the same in every version */
export type Schema = {
  getTypeMap: () => Record<string, object>
  getQueryType: () => object | null | undefined
  getMutationType: () => object | null | undefined
}

type ResolverStep = Pick<StepOptions, 'name' | 'native' | 'failsEntry'> & {
  /** A field of `Query`, `Mutation` or `Subscription` */
  isRoot: boolean
}

export const traceResolver = (resolve: AnyFunction, { isRoot, ...options }: ResolverStep) => {
  // A field is resolved once for every item of a list, and most of them only read a property
  const step = { ...options, layer: 'handler', notableMs: isRoot ? undefined : NOTABLE_MS } as const
  return traceFunction(
    resolve,
    (args) => startField(step, args.findLast(isResolveInfo)),
    (field, result) => {
      field.returned()
      return endWhenSettled(field, result)
    },
  )
}

/**
 * Times the resolvers of a GraphQL schema, and names each request after its operation. For any server that is built on `graphql`.
 *
 * ```ts
 * const schema = traceGraphQL(makeExecutableSchema({ typeDefs, resolvers }))
 * ```
 */
export function traceGraphQL<S extends Schema>(schema: S): S {
  safely(() => {
    const roots = [schema.getQueryType(), schema.getMutationType()]
    for (const [name, type] of Object.entries(schema.getTypeMap())) {
      // GraphQL itself answers questions about the schema with these
      if (name.startsWith('__') || !('getFields' in type)) continue
      for (const [field, definition] of Object.entries((type as ObjectType).getFields()))
        if (typeof definition.resolve === 'function')
          definition.resolve = traceResolver(definition.resolve, {
            name: `${name}.${field}`,
            native: 'GraphQL resolver',
            isRoot: roots.includes(type),
            failsEntry: true,
          })
    }
  })
  return schema
}
