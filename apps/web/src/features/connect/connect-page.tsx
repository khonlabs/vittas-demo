import { useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { PageHeader, Section, TextLink } from '~/components/page'
import { buttonVariants } from '~/components/ui/button'
import { KeyIcon } from '~/icons'
import { queries } from '~/lib/queries'
import { useProject } from '~/lib/scope'
import { ConnectGuide } from './connect-guide'
import { useCreatedKey } from './created-key'
import { Mapping } from './mapping'
import { OwnProjectFirst } from './own-project-first'
import { ReportDeploys } from './report-deploys'
import { Sampling } from './sampling'

export function ConnectPage() {
  const { slug, sample, organizationId } = useProject()
  return (
    <>
      <PageHeader
        title="Connect"
        note="Any app that uses OpenTelemetry can connect and send its traces, logs and metrics. All it needs is the address and an API key."
      />
      {/* The values being tried out belong to one project */}
      <div key={slug} className="space-y-section">
        {sample ? <OwnProjectFirst organizationId={organizationId} /> : <ConnectApp project={slug} />}
        <Sampling project={slug} />
        <Mapping />
      </div>
    </>
  )
}

function ConnectApp({ project }: { project: string }) {
  const { endpoint, apiKeys } = useSuspenseQuery(queries.connection(project)).data
  const [created] = useCreatedKey()
  const hasKey = apiKeys.length > 0
  return (
    <>
      {!hasKey && <KeyFirst />}
      <Section title="Connect an app">
        <div className="max-w-3xl">
          <ConnectGuide
            endpoint={endpoint}
            apiKey={created?.secret}
            keyHelp={
              hasKey &&
              !created && (
                <p className="mt-2 text-xs">
                  Put in the key of this app. If you no longer have it,{' '}
                  <TextLink to="/settings/api-keys">create another API key</TextLink>.
                </p>
              )
            }
          />
        </div>
      </Section>
      <ReportDeploys endpoint={endpoint} />
    </>
  )
}

/** Without a key the receiver refuses everything, so the steps below can't work yet. */
const KeyFirst = () => (
  <div className="flex flex-wrap items-center gap-x-5 gap-y-4 border border-dashed p-5">
    <KeyIcon className="size-6 shrink-0 text-foreground" />
    <div className="min-w-0 flex-1 basis-64">
      <h2 className="font-semibold">Create an API key first</h2>
      <p className="mt-1 text-pretty text-muted-foreground">
        This project has none, so it can't receive data. Once you create one, the steps below have it filled
        in.
      </p>
    </div>
    <Link to="/settings/api-keys" className={buttonVariants({ size: 'lg', className: 'px-4' })}>
      Create an API key
    </Link>
  </div>
)
