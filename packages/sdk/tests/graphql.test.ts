import { afterAll, expect, test } from 'bun:test'
import { SpanKind, SpanStatusCode } from '@opentelemetry/api'
import { buildSchema, graphql, type GraphQLObjectType } from 'graphql'
import { RequestSpan, traceGraphQL, traceJob } from '../src'
import { contexts } from '../src/contexts'
import { recordSpans } from './recorder'

const recorder = recordSpans()
afterAll(recorder.stop)

const schema = buildSchema(`
  type Author { name: String, bio: String }
  type Post { title: String, author: Author }
  type Tag { length: Int }
  type Query { feed: [Post], broken: String, tags: [Tag] }
  type Mutation { publish(title: String): Post }
`)
const typeOf = (name: string) => (schema.getType(name) as GraphQLObjectType).getFields()
typeOf('Query').feed!.resolve = () => [{ title: 'First' }, { title: 'Second' }]
typeOf('Query').tags!.resolve = () => Array.from({ length: 2_000 }, () => ({ text: 'news' }))
typeOf('Tag').length!.resolve = async ({ text }: { text: string }) => text.length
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
  const feed = 'query Feed { feed { title author { name bio } } }'
  // The first one also compiles the code, which takes longer than what counts as fast
  await ask(feed)
  const { spans, entry } = await ask(feed)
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

test('fields of a long list that wait for nothing are no steps, although they end long after they start', async () => {
  const { spans } = await ask('query Tags { tags { length } }')
  // A few can really take long, because the garbage collector ran
  expect(spans.length).toBeLessThan(20)
})

test('an operation that comes without a request, such as over a WebSocket, is one trace with every resolver in it', async () => {
  const run = async (source: string) => {
    recorder.spans().length = 0
    await graphql({ schema, source })
    await Bun.sleep(5)
    return [...recorder.spans()]
  }
  const spans = await run('query Feed { feed { author { name } } }')
  expect(spans.map((span) => span.name)).toEqual(['Query.feed', 'Post.author', 'query Feed'])
  expect(new Set(spans.map((span) => span.spanContext().traceId)).size).toBe(1)
  expect(spans.at(-1)!.attributes['fw.layer']).toBe('job')
  // Every time that it runs is another one
  const [again] = await run('query Feed { feed { author { name } } }')
  expect(again!.spanContext().traceId).not.toBe(spans[0]!.spanContext().traceId)
  const failed = (await run('{ broken }')).find((span) => span.attributes['fw.layer'] === 'job')!
  expect([failed.name, failed.status.code]).toEqual(['query broken', 2])
})

test('a request that a framework without `node:http` hands over has its operation and its errors too', async () => {
  const [span] = await recorder
    .inRequest(async () => {
      const request = new RequestSpan(new Request('http://localhost/graphql', { method: 'POST' }), 'test')
      await contexts.with(request.context, () => graphql({ schema, source: 'query Broken { broken }' }))
      request.end({ route: '/graphql', status: 200 })
    })
    .then((spans) => spans.filter(({ kind }) => kind === SpanKind.SERVER))
  expect(span!.name).toBe('POST /graphql')
  expect(span!.attributes['graphql.operation.name']).toBe('Broken')
  expect(span!.status.code).toBe(SpanStatusCode.ERROR)
})
