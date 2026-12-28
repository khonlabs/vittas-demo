import { type DeployTarget, seenVersions } from '@vittas/clickhouse'
import { batchesOf, sameDeploy, type SeenVersion } from '@vittas/core'
import { changeDeploys, type RecordedDeploy, recordedDeploys, schema } from '@vittas/postgres'
import { each } from '../each'
import type { Job, JobContext } from '../job'
import { type FoundDeploy, rollbackOf } from '../rollback'

const { deployment } = schema

const placeOf = ({ service, environment }: DeployTarget) => `${service}\n${environment}`

/** A version never seen before is a deploy at its first request, so teams without CI reporting still get before and after comparisons. */
function newVersions(seen: SeenVersion[], recorded: FoundDeploy[]): FoundDeploy[] {
  const known = new Set(recorded.map(({ version }) => version))
  return seen
    .filter(({ version }) => !known.has(version))
    .map(({ service, environment, version, firstSeen }) => ({ service, environment, version, ts: firstSeen }))
}

type Stores = Pick<JobContext, 'postgres' | 'clickhouse'>
type SeenInProject = { projectId: string; seen: SeenVersion[]; recorded: RecordedDeploy[] }

async function addDeploys({ postgres, clickhouse }: Stores, { projectId, seen, recorded }: SeenInProject) {
  const recordedAt = Map.groupBy(recorded, placeOf)
  const found: FoundDeploy[] = []
  for (const [place, versions] of Map.groupBy(seen, placeOf)) {
    const known = recordedAt.get(place) ?? []
    const news = newVersions(versions, known)
    found.push(...news, ...(await rollbackOf(clickhouse, projectId, versions, [...known, ...news])))
  }
  if (found.length === 0) return

  await changeDeploys(postgres, projectId, async (tx, current) => {
    const currentAt = Map.groupBy(current, placeOf)
    // CI may have reported some of them since we looked
    const rows = found
      .filter((deploy) => !sameDeploy(currentAt.get(placeOf(deploy)) ?? [], deploy))
      .map(({ ts, ...deploy }) => ({
        ...deploy,
        projectId,
        source: 'detected' as const,
        deployedAt: new Date(ts),
      }))
    for (const batch of batchesOf(rows)) await tx.insert(deployment).values(batch)
  })
}

/** What the requests show and what is saved already, of one project or of all. An app that sends no version has no deploys. */
async function versionsOf({ postgres, clickhouse }: Stores, projectId?: string) {
  const [seen, recorded] = await Promise.all([
    seenVersions(clickhouse, projectId),
    recordedDeploys(postgres, projectId),
  ])
  return { seen: seen.filter(({ version }) => version !== ''), recorded }
}

/** Adds the deploys of one project. Without them, an error in the first request of a new version could not be linked to its deploy. */
export async function detectDeploysOf(stores: Stores, projectId: string) {
  await addDeploys(stores, { projectId, ...(await versionsOf(stores, projectId)) })
}

export const detectDeployments: Job = {
  name: 'detect-deployments',
  everyMs: 15_000,
  async run(context) {
    const { seen, recorded } = await versionsOf(context)
    const recordedIn = Map.groupBy(recorded, (deploy) => deploy.projectId)
    await each(context, [...Map.groupBy(seen, (version) => version.projectId)], {
      work: ([id, versions]) =>
        addDeploys(context, { projectId: id, seen: versions, recorded: recordedIn.get(id) ?? [] }),
      failure: 'Deploy detection failed',
      about: ([id]) => ({ projectId: id }),
    })
  },
}
