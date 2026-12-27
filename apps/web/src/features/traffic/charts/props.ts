import type { RequestFilter } from '@vitthas/contracts'
import type { Scope } from '~/lib/search'
import type { Region } from './request-cloud'

/** What every chart of the selected requests gets. */
export type RequestChartProps = {
  scope: Scope
  filter: RequestFilter
  height: number
  /** The part whose requests are listed. */
  selected?: Region
  onSelect: (region: Region) => void
}
