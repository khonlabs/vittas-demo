import type { Deploy } from '@vittas/contracts'
import { useDeployedTo } from '~/lib/environments'

/** The environment of a deploy, to put right behind its version. Shows nothing in a project with one environment. */
export const DeployedTo = ({ deploy }: { deploy: Deploy }) => useDeployedTo()(deploy)
