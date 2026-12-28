import { type AnyFunction, traceResolver as traceCalls } from '@vittas/sdk'
import { METADATA } from './metadata'

const ROOTS = ['Query', 'Mutation', 'Subscription']

type Resolver = {
  run: AnyFunction
  handler: AnyFunction
  name: string
  /** NestJS leaves filters out for fields, unless the app asks for them. Then an error goes straight into the answer. */
  hasFilters: boolean
}

/** One step per resolver, which includes its guards and pipes, because many of them run at the same time */
export function traceResolver({ run, handler, name, hasFilters }: Resolver) {
  const type = Reflect.getMetadata(METADATA.resolver, handler)
  const isRoot = ROOTS.includes(type)
  return traceCalls(run, {
    name,
    native: isRoot ? `@${type}` : '@ResolveField',
    isRoot,
    failsEntry: !hasFilters,
  })
}
