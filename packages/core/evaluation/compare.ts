/**
 * Compares the accuracy of our grouping with common approaches. Prints Markdown tables.
 *
 *   bun run eval:fingerprint
 */
import { CORPORA } from './corpora'
import { type Occurrence, scoreGrouping } from './score'
import { STRATEGIES, vittas } from './strategies'

/** Our method was first tuned by looking at this app only, so the other two show how well it works on code it had never seen */
const TUNED_ON = 'shop'

const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`
const row = (cells: (string | number)[]) => `| ${cells.join(' | ')} |`

const scoresOf = (occurrences: Occurrence[], groupOf: (occurrence: Occurrence) => string) => {
  const { precision, recall, f1, groups, defects } = scoreGrouping(occurrences, groupOf)
  return [percent(precision), percent(recall), percent(f1), groups, defects]
}

function compare(title: string, occurrences: Occurrence[]) {
  const { defects } = scoreGrouping(occurrences, vittas)
  console.log(`${title}: ${occurrences.length} occurrences from ${defects} causes\n`)
  console.log('| Method | Precision | Recall | F1 | Groups | Causes |\n| --- | --- | --- | --- | --- | --- |')
  for (const [name, groupOf] of Object.entries(STRATEGIES))
    console.log(row([name, ...scoresOf(occurrences, groupOf)]))
  console.log()
}

const heldOut = CORPORA['Node.js'].filter(({ app }) => app !== TUNED_ON)
compare('Node.js, apps not used for tuning', heldOut)
compare(
  'Every app on every runtime',
  // The same app on Node.js and on Bun is two apps, because nobody runs one service on both
  Object.entries(CORPORA).flatMap(([runtime, corpus]) =>
    corpus.map((occurrence) => ({ ...occurrence, app: `${runtime} ${occurrence.app}` })),
  ),
)

console.log('Vittas by language\n')
console.log(
  '| Runtime | App | Precision | Recall | F1 | Groups | Causes |\n| --- | --- | --- | --- | --- | --- | --- |',
)
for (const [runtime, corpus] of Object.entries(CORPORA)) {
  const apps = Map.groupBy(corpus as Occurrence[], ({ app }) => app)
  for (const [app, own] of apps) console.log(row([runtime, app, ...scoresOf(own, vittas)]))
  if (apps.size > 1) console.log(row([runtime, 'all', ...scoresOf(corpus, vittas)]))
}

for (const [runtime, corpus] of Object.entries(CORPORA)) {
  const { split, mixed } = scoreGrouping(corpus, vittas)
  console.log(`\n${runtime}`)
  console.log(`One cause split into several groups: ${split.join(', ') || 'none'}`)
  console.log(`Different causes merged together: ${mixed.join(', ') || 'none'}`)
}
