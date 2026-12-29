import type { Setup } from '../snippets'
import { aspnetGuide } from './aspnet'
import { goGuide } from './go'
import { laravelGuide } from './laravel'
import { npmGuide } from './npm'
import { pythonGuide } from './python'
import { springGuide } from './spring'
import type { GuideStep } from './step'

export type { GuideStep, Snippet } from './step'

const AUTO = '@opentelemetry/auto-instrumentations-node'

const STANDARD: GuideStep = {
  title: 'Install OpenTelemetry and start your app',
  note: "Works with hapi and most other frameworks for Node.js without code changes. For other languages, use the same .env values with that language's SDK.",
  snippets: {
    Bun: [
      {
        title: 'Terminal',
        code: `bun add @opentelemetry/api ${AUTO}
bun --preload ${AUTO}/register app.js`,
      },
    ],
    'Node.js': [
      {
        title: 'Terminal',
        code: `npm install @opentelemetry/api ${AUTO}
node --env-file=.env --require ${AUTO}/register app.js`,
      },
    ],
  },
}

/** What to do with the app after setting the variables, for the framework that people chose. */
export function guideFor(setup: Setup, endpoint: string): GuideStep[] {
  switch (setup) {
    case 'standard':
      return [STANDARD]
    case 'gin':
    case 'echo':
    case 'fiber':
    case 'chi':
    case 'mux':
    case 'http':
      return goGuide(setup, endpoint)
    case 'fastapi':
    case 'django':
    case 'flask':
      return pythonGuide(setup, endpoint)
    case 'spring':
      return springGuide(endpoint)
    case 'laravel':
      return laravelGuide(endpoint)
    case 'aspnet':
      return aspnetGuide(endpoint)
    default:
      return npmGuide(setup, endpoint)
  }
}
