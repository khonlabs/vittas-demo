type Step = { id: string; parentId: string; kind: string; startMs: number; durationMs: number }

/** Where a step that came from another process belongs, when its clock puts it at a time that can't be */
function startWithin(parent: Step, parentStart: number, { kind, durationMs }: Step, start: number) {
  const parentEnd = parentStart + parent.durationMs
  if (kind === 'server' && (start < parentStart || start > parentEnd))
    return parentStart + Math.max(0, parent.durationMs - durationMs) / 2
  if (kind === 'consumer' && start < parentStart) return parentEnd
  return start
}

/**
 * When each step of a trace started, counted from the first one.
 *
 * Every machine has its own clock. One that is seconds apart would put a called service before or long after the call to it.
 * Such a step moves into the middle of its call, like for the time by layer, and everything in it moves along.
 */
export function startsOf(steps: Step[]) {
  const byId = new Map(steps.map((step) => [step.id, step]))
  const childrenOf = Map.groupBy(steps, (step) => step.parentId)
  const starts = new Map(steps.map((step) => [step.id, step.startMs]))
  // An array also visits what is added on the way
  const moved = steps.filter((step) => !byId.has(step.parentId)).map((step) => ({ step, by: 0 }))
  for (const { step, by } of moved)
    for (const child of childrenOf.get(step.id) ?? []) {
      const start = startWithin(step, starts.get(step.id)!, child, child.startMs + by)
      starts.set(child.id, start)
      moved.push({ step: child, by: start - child.startMs })
    }
  const first = steps.reduce((min, { id }) => Math.min(min, starts.get(id)!), Number.POSITIVE_INFINITY)
  return new Map([...starts].map(([id, start]) => [id, start - first]))
}
