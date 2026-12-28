import { useOnEnvironment } from '~/lib/environments'
import { useScope } from '~/lib/scope'

type OnEnvironmentProps = { name: string }

/** Where something runs, to put right behind it: " on staging". Shows nothing in a project with one environment. */
export const OnEnvironment = ({ name }: OnEnvironmentProps) => useOnEnvironment()(name)

/** The same for a row of a list. While the page is about one environment, every row would say the same. */
export const RowOnEnvironment = ({ name }: OnEnvironmentProps) =>
  useScope().environment === 'all' && <OnEnvironment name={name} />
