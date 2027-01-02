import type { AiEvidence, Evidence } from '@vittas/contracts'

/** Evidence that has no place in a list yet */
export type Unnumbered<Item> = Item extends { id: string } ? Omit<Item, 'id'> : never

/** Assigns ids E1, E2 in the order they should be read. `after` is how many come before these. */
export const numbered = <Item extends AiEvidence = Evidence>(evidence: Unnumbered<Item>[], after = 0) =>
  evidence.map((item, index) => ({ id: `E${after + index + 1}`, ...item })) as unknown as Item[]
