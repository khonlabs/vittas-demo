import { type ReactNode, useState } from 'react'
import { CodeBlock } from '~/components/code-block'
import { Segmented } from '~/components/segmented'
import { FrameworkPicker } from './framework-picker'
import { guideFor, type GuideStep, type Snippet } from './guides'
import { envFile, isLocal, type Setup } from './snippets'

type ConnectGuideProps = {
  endpoint: string
  apiKey?: string
  /** Shown under the .env file, to help people who no longer have their key. */
  keyHelp?: ReactNode
  children?: ReactNode
}

/** The steps to connect an app to a project. `children` is the last step, which differs per page. */
export function ConnectGuide({ endpoint, apiKey, keyHelp, children }: ConnectGuideProps) {
  const [setup, setSetup] = useState<Setup>('elysia')
  return (
    <div className="space-y-8">
      <FrameworkPicker value={setup} onChange={setSetup} />
      <ol className="space-y-8 [counter-reset:step]">
        <Step
          title="Add this to your app's .env file"
          note={
            <>
              {apiKey && 'The API key is only shown this once. '}
              {isLocal(endpoint) &&
                'If your app runs in Docker, use host.docker.internal instead of localhost.'}
            </>
          }
        >
          <CodeBlock title=".env" code={envFile(setup, { endpoint, apiKey })} />
          {keyHelp}
        </Step>
        {guideFor(setup, endpoint).map(({ title, note, snippets }) => (
          <Step key={`${setup} ${title}`} title={title} note={note}>
            {Array.isArray(snippets) ? (
              <Snippets of={snippets} />
            ) : (
              <ChosenSnippets title={title} of={snippets} />
            )}
          </Step>
        ))}
        {children}
      </ol>
    </div>
  )
}

const Snippets = ({ of }: { of: Snippet[] }) => (
  <div className="space-y-3">
    {of.map((snippet) => (
      <CodeBlock key={snippet.title} {...snippet} />
    ))}
  </div>
)

type ChosenSnippetsProps = { title: string; of: Exclude<GuideStep['snippets'], Snippet[]> }

function ChosenSnippets({ title, of }: ChosenSnippetsProps) {
  const names = Object.keys(of)
  const [name, setName] = useState(names[0]!)
  return (
    <>
      <Segmented
        label={title}
        value={name}
        options={names.map((value) => ({ value, label: value }))}
        onChange={setName}
        className="mb-3"
      />
      <Snippets of={of[name]!} />
    </>
  )
}

export function Step({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 [counter-increment:step] before:flex before:size-7 before:items-center before:justify-center before:bg-accent before:text-xs before:font-semibold before:text-primary before:content-[counter(step)]">
      <div className="min-w-0">
        <h2 className="text-base leading-7 font-semibold">{title}</h2>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
        <div className="mt-3">{children}</div>
      </div>
    </li>
  )
}
