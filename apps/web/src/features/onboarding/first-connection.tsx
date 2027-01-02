import { useSuspenseQuery } from '@tanstack/react-query'
import type { CreatedApiKey, Project } from '@vittas/contracts'
import { toast } from 'sonner'
import { CodeBlock } from '~/components/code-block'
import { Button } from '~/components/ui/button'
import { ConnectGuide, Step } from '~/features/connect/connect-guide'
import { isLocal, testCommand } from '~/features/connect/snippets'
import { useCreateApiKey } from '~/features/connect/use-create-api-key'
import { TrySample } from '~/features/projects/try-sample'
import { queries } from '~/lib/queries'
import { FirstTrace } from './first-trace'

type FirstConnectionProps = {
  project: Project
  /** The one that came with the project. Nobody can read it again later, but they can create another one here. */
  firstKey?: CreatedApiKey
}

/** Connects a project's first app, from pasting .env to seeing a trace. */
export function FirstConnection({ project: { slug, organizationId }, firstKey }: FirstConnectionProps) {
  const { endpoint, apiKeys } = useSuspenseQuery(queries.connection(slug)).data
  const createKey = useCreateApiKey(slug)
  const create = () =>
    createKey.mutate(
      { name: `Key ${apiKeys.length + 1}` },
      { onError: (error) => toast.error(error.message) },
    )
  const apiKey = (createKey.data ?? firstKey)?.secret
  return (
    <>
      <ConnectGuide
        endpoint={endpoint}
        apiKey={apiKey}
        keyHelp={
          !apiKey && (
            <p className="mt-2 flex flex-wrap items-center gap-x-3 text-xs">
              Lost the API key?
              <Button variant="outline" size="sm" disabled={createKey.isPending} onClick={create}>
                Create a new one in this file
              </Button>
            </p>
          )
        }
      >
        <Step title="Call your app's API once">
          <FirstTrace project={slug} />
          <Troubleshooting endpoint={endpoint} apiKey={apiKey} />
        </Step>
      </ConnectGuide>
      <TrySample organizationId={organizationId} />
    </>
  )
}

function Troubleshooting({ endpoint, apiKey }: { endpoint: string; apiKey?: string }) {
  return (
    <details className="mt-3 text-xs">
      <summary className="w-fit cursor-pointer font-medium underline decoration-muted-foreground/60 underline-offset-4 hover:decoration-current">
        I called it, but no trace arrived
      </summary>
      <ol className="mt-3 list-decimal space-y-3 pl-5">
        <li>
          Restart your app after changing .env, then call the API again. A trace takes a few seconds to
          arrive.
        </li>
        <li>
          Check your app's log. Lines that start with <code className="font-mono">[vittas]</code> say why
          sending failed.
        </li>
        <li className="space-y-2">
          <p>Run this command from the same place your app runs, to see if it can reach Vittas.</p>
          <CodeBlock title="Test the connection" code={testCommand({ endpoint, apiKey })} />
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>200 means the address and the key are right. Go back to steps 1 and 2.</li>
            <li>401 means the key is wrong. Copy the whole .env again.</li>
            <li>
              No connection at all means your app can't reach this address.
              {isLocal(endpoint) && " Apps in Docker or on another machine can't use localhost."}
            </li>
          </ul>
        </li>
      </ol>
    </details>
  )
}
