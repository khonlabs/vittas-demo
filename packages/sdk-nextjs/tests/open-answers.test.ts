import { testOpenAnswers } from '@vittas/testing/open-answers'
import { launchNextApp } from './next-app'

testOpenAnswers({
  launch: (runtime) => launchNextApp({ runtime, copy: `open-answers-${runtime}` }),
  prefix: '/api/answers',
  hasSockets: false,
})
