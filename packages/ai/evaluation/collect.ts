/**
 * Saves the issues that detectors found in the simulated systems for testing. Run `bun run seed`, wait for all issues to show,
 * and ask for an explanation of every error, with any AI connected. That request has the evidence that an AI gets on top of the stored one.
 *
 *   bun packages/ai/evaluation/collect.ts
 */
import { join } from 'node:path'
import { connectPostgres } from '@vittas/postgres'
import { readEnv } from '@vittas/runtime'

const postgres = connectPostgres(readEnv().DATABASE_URL)
const issues = await postgres.query.issue.findMany({
  columns: { kind: true, title: true, evidence: true },
  with: { explanations: { columns: { evidence: true }, orderBy: { createdAt: 'desc' }, limit: 1 } },
  orderBy: { kind: 'asc', title: 'asc' },
})
// With a single piece of evidence the model cannot cite the wrong one, so it tells us little
const kept = issues
  .map(({ explanations: [asked], ...issue }) => ({
    ...issue,
    evidence: asked?.evidence ?? issue.evidence,
  }))
  .filter(({ evidence }) => evidence.length > 1)
await Bun.write(join(import.meta.dir, 'issues.json'), JSON.stringify(kept, null, 1))
console.log(`Saved ${kept.length} issues`)
await postgres.close()
