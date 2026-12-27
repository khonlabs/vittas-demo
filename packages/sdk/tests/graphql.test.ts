import { afterAll, expect, test } from 'bun:test'
import { buildSchema, graphql, type GraphQLObjectType } from 'graphql'
import { traceGraphQL, traceJob } from '../src'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)

const schema = buildSchema(`
  type Author { name: String, bio: String }
  type Post { title: String, author: Author }
  type Query { feed: [Post], broken: String }
  type Mutation { publish(title: String): Post }
`)
const typeOf = (name: string) => (schema.getType(name) as GraphQLObjectType).getFields()
typeOf('Query').feed!.resolve = () => [{ title: 'First' }, { title: 'Second' }]
typeOf('Query').broken!.resolve = async () => {
  throw new Error('The feed is empty')
}
typeOf('Mutation').publish!.resolve = (_, { title }) => ({ title })
typeOf('Post').author!.resolve = async (_, _args, _context, info) => {
  // Fast for the first one
  if (info.path.prev?.key === 1) await Bun.sleep(3)
  return { name: 'Ada' }
}
traceGraphQL(schema)

/** Stands for the request that a server would answer */
async function ask(source: string) {
  const answer = traceJob('POST /graphql', () => graphql({ schema, source }))
  const spans = await recorder.inRequest(answer)
  return { spans, entry: spans.at(-1)! }
}

test('a request is known by its operation, and every resolver that took time is a step', async () => {
  const { spans, entry } = await ask('query Feed { feed { title author { name bio } } }')
  expect(entry.name).toBe('query Feed')
  expect(entry.attributes).toMatchObject({
    'graphql.operation.type': 'query',
    'graphql.operation.name': 'Feed',
  })
  // The first author was there at once, and fields without a resolver are not worth a step
  expect(spans.map((span) => span.name)).toEqual(['Query.feed', 'Post.author', 'query Feed'])
})

test('an operation without a name is known by the field that it asks for', async () => {
  expect((await ask('mutation { publish(title: "my secret") { title } }')).entry.name).toBe(
    'mutation publish',
  )
})

test('an error of a resolver is a failure of the request, although the answer has status 200', async () => {
  const { spans, entry } = await ask('{ broken }')
  expect(entry.status.code).toBe(2)
  expect(spans.filter((span) => span.events.length > 0).map((span) => span.name)).toEqual(['Query.broken'])
})
