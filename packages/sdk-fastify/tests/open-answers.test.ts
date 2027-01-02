import { testOpenAnswers } from '@vittas/testing/open-answers'
import { launchTracedApp } from '@vittas/testing/traced-app'

testOpenAnswers({
  launch: (runtime) => launchTracedApp(`${import.meta.dir}/open-answers-app.ts`, { runtime }),
})
