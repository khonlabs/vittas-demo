import { type AnyFunction, wrapFunction } from './methods'
import { safely } from './safely'
import { chain, describeEntry, failEntry, NOTABLE_MS, startJob, startStep, traceCall } from './step'

/** The part of `GraphQLResolveInfo` that says which operation a resolver works for */
type ResolveInfo = {
  fieldName: string
  path: { prev?: unknown }
  operation: { operation: string; name?: { value: string } }
}

export const isResolveInfo = (value: unknown): value is ResolveInfo =>
  typeof value === 'object' &&
  value !== null &&
  'fieldName' in value &&
  'operation' in value &&
  'path' in value

/** Every operation has the same URL, so the request is known by its operation. One without a name is known by the field it asks for. */
export function describeOperation({ fieldName, path, operation }: ResolveInfo) {
  if (path.prev) return
  const type = operation.operation
  const name = operation.name?.value ?? fieldName
  describeEntry(`${type} ${name}`, { 'graphql.operation.type': type, 'graphql.operation.name': name })
}

type Field = { resolve?: AnyFunction }
type ObjectType = { getFields: () => Record<string, Field> }

/** The part of `GraphQLSchema` that is the same in every version */
export type Schema = {
  getTypeMap: () => Record<string, object>
  getQueryType: () => object | null | undefined
  getMutationType: () => object | null | undefined
}

const traceResolver = (resolve: AnyFunction, name: string, isRoot: boolean) =>
  wrapFunction(resolve, (call, args) => {
    const native = 'GraphQL resolver'
    const step =
      // A field is resolved once for every item of a list, and most of them only read a property
      startStep({ name, layer: 'handler', native, notableMs: isRoot ? undefined : NOTABLE_MS }) ??
      startJob({ name, native })
    const info = args.findLast(isResolveInfo)
    if (info) safely(() => describeOperation(info))
    // An error goes into the answer, which has status 200
    return traceCall(step, () => {
      try {
        const result: unknown = call()
        return result instanceof Promise ? chain(result, (value) => value, failEntry) : result
      } catch (error) {
        failEntry(error)
        throw error
      }
    })
  })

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
          definition.resolve = traceResolver(definition.resolve, `${name}.${field}`, roots.includes(type))
    }
  })
  return schema
}
