import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ApiKey, CreateApiKeyInputSchema, type CreatedApiKey } from '@vitthas/contracts'
import { toast } from 'sonner'
import { Ago } from '~/components/ago'
import { ConfirmButton } from '~/components/confirm-button'
import { CopyButton } from '~/components/copy-button'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { List, PageHeader, Section } from '~/components/page'
import { buttonVariants } from '~/components/ui/button'
import { ArrowRightIcon, DeleteIcon } from '~/icons'
import { api } from '~/lib/api'
import { count, day } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useProject } from '~/lib/scope'
import { useCreatedKey } from './created-key'
import { OwnProjectFirst } from './own-project-first'
import { useCreateApiKey } from './use-create-api-key'

export function ApiKeysPage() {
  const { slug, name, sample, organizationId } = useProject()
  return (
    <>
      <PageHeader
        title="API keys"
        note={`An app sends a key with its data, and the key says that the data belongs to ${name}.`}
      />
      {/* A half-typed name belongs to the previous project */}
      <div key={slug} className="space-y-section">
        {sample ? <OwnProjectFirst organizationId={organizationId} /> : <ApiKeys project={slug} />}
      </div>
    </>
  )
}

function ApiKeys({ project }: { project: string }) {
  const { apiKeys } = useSuspenseQuery(queries.connection(project)).data
  const [created] = useCreatedKey()
  return (
    <>
      <Section
        title="Create an API key"
        note="Use a separate key for each place, so you can revoke one without touching the others."
      >
        <CreateKey project={project} />
        {created && <NewKey apiKey={created} />}
      </Section>
      <Section
        title={apiKeys.length > 0 ? count(apiKeys.length, 'API key') : 'No API keys yet'}
        note={apiKeys.length === 0 && 'Apps can send data to this project once it has one.'}
      >
        {apiKeys.length > 0 && <KeyList project={project} keys={apiKeys} />}
      </Section>
    </>
  )
}

function CreateKey({ project }: { project: string }) {
  const [, setCreated] = useCreatedKey()
  const create = useCreateApiKey(project)
  const form = useAppForm({
    defaultValues: { name: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: CreateApiKeyInputSchema },
    onSubmit: ({ value, formApi }) =>
      create.mutateAsync(value).then(
        (key) => {
          setCreated(key)
          formApi.reset()
        },
        () => {},
      ),
  })
  return (
    <form.AppForm>
      <form.FormBody error={create.error} className="flex max-w-xl flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <form.AppField name="name">
            {(field) => <field.TextField label="Name" placeholder="production" autoComplete="off" />}
          </form.AppField>
        </div>
        <form.SubmitButton className="w-auto px-5">Create key</form.SubmitButton>
      </form.FormBody>
    </form.AppForm>
  )
}

/** Stays until the user leaves the settings of the project. */
const NewKey = ({ apiKey: { name, secret } }: { apiKey: CreatedApiKey }) => (
  <div role="status" className="mt-6 border border-primary bg-accent/40 p-4">
    <p className="font-medium">Copy {name} now. It is only shown once.</p>
    <div className="mt-2 flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">{secret}</code>
      <CopyButton text={secret} />
    </div>
    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-3 border-t pt-4">
      <p className="min-w-0 flex-1 basis-56 text-muted-foreground">
        The steps to connect an app have this key filled in.
      </p>
      <Link to="/settings/connect" className={buttonVariants({ size: 'lg', className: 'px-4' })}>
        Connect an app <ArrowRightIcon />
      </Link>
    </div>
  </div>
)

function KeyList({ project, keys }: { project: string; keys: ApiKey[] }) {
  const queryClient = useQueryClient()
  const [created, setCreated] = useCreatedKey()
  const revoke = useMutation({
    mutationFn: (key: ApiKey) => api.revokeApiKey(project, key.id),
    onSuccess: async (_, key) => {
      if (key.id === created?.id) setCreated(undefined)
      await queryClient.invalidateQueries(queries.connection(project))
      toast.success(`Revoked ${key.name}`)
    },
    onError: (error) => toast.error(error.message),
  })
  return (
    <List>
      {keys.map((key) => (
        <li key={key.id} className="list-row flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{key.name}</p>
            <p className="text-xs text-muted-foreground">
              <span className="font-mono">{key.prefix}…</span>{' '}
              {key.lastUsedAt ? (
                <>
                  Last used <Ago ts={key.lastUsedAt} />
                </>
              ) : (
                `Created on ${day(key.createdAt)}, never used`
              )}
            </p>
          </div>
          <ConfirmButton
            variant="ghost"
            size="icon-lg"
            aria-label={`Revoke ${key.name}`}
            title={`Revoke ${key.name}?`}
            description="Apps with this key will stop being able to send traces within 30 seconds. A revoked key can't be used again."
            action="Revoke key"
            onConfirm={() => revoke.mutate(key)}
          >
            <DeleteIcon />
          </ConfirmButton>
        </li>
      ))}
    </List>
  )
}
