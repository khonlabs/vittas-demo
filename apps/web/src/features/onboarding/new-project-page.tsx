import { useMutation } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { type CreateProjectInput, CreateProjectInputSchema, type Organization } from '@vittas/contracts'
import { useState } from 'react'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { BackLink, FocusPage, PageHeader, TextLink } from '~/components/page'
import { useCreatedKey } from '~/features/connect/created-key'
import { TrySample } from '~/features/projects/try-sample'
import { api } from '~/lib/api'
import { useOrganizations, useProjectsIn } from '~/lib/scope'

export function NewProjectPage() {
  const { organization: chosen } = useSearch({ from: '/_focus/projects/new' })
  // This page's loader made sure the organization exists
  const organization = useOrganizations().find(({ id }) => id === chosen)!
  const create = useMutation({
    mutationFn: (input: CreateProjectInput) => api.createProject(organization.id, input),
  })
  const [, setCreated] = useCreatedKey()
  const navigate = useNavigate()
  const createAndConnect = async (input: CreateProjectInput) => {
    const { slug, apiKey } = await create.mutateAsync(input)
    setCreated(apiKey)
    // The project has an address of its own, so neither reloading nor going back leads to creating it again
    await navigate({ to: '/projects/$project/connect', params: { project: slug }, replace: true })
  }
  return <NameForm organization={organization} error={create.error} onSubmit={createAndConnect} />
}

type NameFormProps = {
  organization: Organization
  error: Error | null
  onSubmit: (input: CreateProjectInput) => Promise<void>
}

function NameForm({ organization, error, onSubmit }: NameFormProps) {
  // As they were when the page opened. The new one joins the list before the next step shows.
  const [projects] = useState(useProjectsIn(organization.id))
  const isFirst = projects.every((project) => project.sample)
  const form = useAppForm({
    defaultValues: { name: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: CreateProjectInputSchema },
    onSubmit: ({ value }) => onSubmit(value).catch(() => {}),
  })
  return (
    <FocusPage>
      <PageHeader
        back={
          projects.length > 0 && (
            <BackLink to="/projects" search={{ organization: organization.id }}>
              New project in {organization.name}
            </BackLink>
          )
        }
        title={isFirst ? 'Create your first project' : 'Create project'}
        note="Put all services that work together in one project, so traces can follow a request across them."
      />
      <form.AppForm>
        <form.FormBody error={error} className="space-y-5">
          <form.AppField name="name">
            {(field) => (
              <field.TextField label="Project name" placeholder="Online store" autoComplete="off" autoFocus />
            )}
          </form.AppField>
          <form.SubmitButton>Create project</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
      {isFirst && (
        <p className="mt-5 text-center text-muted-foreground">
          Used Vittas before?{' '}
          <TextLink to="/organization/transfer" search={{ organization: organization.id }}>
            Import an export
          </TextLink>
        </p>
      )}
      <TrySample organizationId={organization.id} />
    </FocusPage>
  )
}
