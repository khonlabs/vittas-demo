import type { AlertDeploy } from '@vittas/contracts'
import { onEnvironment } from '@vittas/core'
import { clock, cut } from '../../message'
import type { LinkTo } from './alert-frame'
import { Item, Part, TextLink } from './layout'

const aboutDeploy = ({ previousVersion, ts, author }: AlertDeploy) =>
  [
    previousVersion ? `Replaced ${previousVersion} on` : 'Deployed on',
    clock.dateTime(ts),
    author && `by ${author}`,
  ]
    .filter(Boolean)
    .join(' ')

type DeployListProps = { title: string; deploys: AlertDeploy[]; linkTo: LinkTo }

export const DeployList = ({ title, deploys, linkTo }: DeployListProps) =>
  deploys.length > 0 && (
    <Part title={title}>
      {deploys.map((deploy) => (
        <Item
          key={deploy.id}
          title={
            <>
              <TextLink url={linkTo(`/deploys/${deploy.id}`)}>
                {deploy.service} {deploy.version}
                {onEnvironment(deploy.environment)}
              </TextLink>
              {deploy.message && `: ${cut(deploy.message.split('\n')[0]!)}`}
            </>
          }
          note={aboutDeploy(deploy)}
        />
      ))}
    </Part>
  )
