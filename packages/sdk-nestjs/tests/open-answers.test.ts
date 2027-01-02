import { describe } from 'bun:test'
import { testOpenAnswers } from '@vittas/testing/open-answers'
import { launchTracedApp } from '@vittas/testing/traced-app'

describe.each([
  ['Express', {}],
  ['Fastify', { FASTIFY: 'yes' }],
])('NestJS with %s', (_, env) =>
  testOpenAnswers({
    launch: (runtime) => launchTracedApp(`${import.meta.dir}/open-answers-app.ts`, { runtime, env }),
  }),
)
