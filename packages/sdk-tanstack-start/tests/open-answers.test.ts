import { beforeAll } from 'bun:test'
import { testOpenAnswers } from '@vittas/testing/open-answers'
import { buildApp, launchBuiltApp } from './launch'

beforeAll(buildApp, 120_000)

testOpenAnswers({ launch: launchBuiltApp, prefix: '/api/answers', hasSockets: false })
