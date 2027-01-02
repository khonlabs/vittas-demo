import type { ClickHouse, CountedProject } from '@vittas/clickhouse'
import type { Deploy, Evidence, IssueKind } from '@vittas/contracts'
import type { Database } from '@vittas/postgres'

/** An issue found by a detector. Whether the user has already dealt with it is not known yet. */
export type Finding = {
  /** `error` comes from grouping exceptions, not from a detector */
  kind: Exclude<IssueKind, 'error'>
  /** Stays the same on every run for as long as it is the same issue. Another one in each environment. */
  fingerprint: string
  title: string
  service: string
  environment: string
  routeId: string
  evidence: Evidence[]
  suspect: Deploy | null
  firstSeen: number
  lastSeen: number
}

export type DetectContext = {
  postgres: Database
  clickhouse: ClickHouse
  project: CountedProject
  /** Deploys of the project, newest first */
  deploys: Deploy[]
  /** Deploys that made things worse. They are checked again days later to see if it is still bad. */
  regressed: ReadonlySet<string>
  /** Fingerprints of the issues that are open */
  open: ReadonlySet<string>
  /** Requests longer than this are slow, as set by the project */
  slowMs: number
}

/** Detectors read only this period, so checking the same period again gives the same result */
export type Window = { from: number; to: number }

export type Detected = {
  findings: Finding[]
  /** Fingerprints of problems that have certainly ended, by the requests since then */
  over: string[]
}

export type Detector = (context: DetectContext, window: Window) => Promise<Detected>

export const detected = (results: { finding: Finding; isOver: boolean }[]): Detected => ({
  findings: results.map(({ finding }) => finding),
  over: results.flatMap(({ finding, isOver }) => (isOver ? finding.fingerprint : [])),
})

type WithoutId<T> = T extends { id: string } ? Omit<T, 'id'> : never

/** Assigns ids E1, E2 in the order they should be read */
export const numbered = (evidence: WithoutId<Evidence>[]) =>
  evidence.map((item, index) => ({ id: `E${index + 1}`, ...item })) as Evidence[]
