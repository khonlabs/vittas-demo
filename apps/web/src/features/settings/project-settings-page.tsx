import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { type Project, type RenameProjectInput, RenameProjectInputSchema } from '@vittas/contracts'
import { toast } from 'sonner'
import { ConfirmButton } from '~/components/confirm-button'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { PageHeader, Section, TextLink } from '~/components/page'
import { useDeleteProject } from '~/features/projects/use-delete-project'
import { api } from '~/lib/api'
import { useProject, useScope } from '~/lib/scope'
import { HealthChecks } from './health-checks'
import { MoveProject } from './move-project'
import { PublicLinks } from './public-links'

export function ProjectSettingsPage() {
  const project = useProject()
  // Not the one of the project, which changes a moment before the address does. The page would be empty in between.
  const { project: slug } = useScope()
  return (
    // A half-typed name belongs to the previous project
    <div key={project.id}>
      <PageHeader
        title="This project"
        note="Its name and slug, which requests count, what is public, and how to move or delete it."
      />
      <div className="space-y-section">
        <RenameProject project={project} />
        <HealthChecks project={slug} />
        <PublicLinks project={slug} />
        {!project.sample && <MoveProject project={project} />}
        <DeleteProject project={project} />
      </div>
    </div>
  )
}

function RenameProject({ project }: { project: Project }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const rename = useMutation({
    mutationFn: (input: RenameProjectInput) => api.renameProject(project.slug, input),
    onSuccess: async (_, { slug }) => {
      // Another project may have had this slug until a moment ago, and its data must not show here
      queryClient.removeQueries({ type: 'inactive', predicate: ({ queryKey }) => queryKey[1] === slug })
      await navigate({
        to: '.',
        search: (prev) => ({ ...prev, project: slug }),
        replace: true,
        resetScroll: false,
      })
      toast.success('Name and slug saved')
    },
  })
  const form = useAppForm({
    defaultValues: { name: project.name, slug: project.slug },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: RenameProjectInputSchema },
    onSubmit: ({ value }) => rename.mutateAsync(value).catch(() => {}),
  })
  return (
    <Section title="Name and slug">
      <form.AppForm>
        <form.FormBody error={rename.error} className="max-w-xl space-y-5">
          <form.AppField name="name">
            {(field) => <field.TextField label="Name" autoComplete="off" />}
          </form.AppField>
          <form.AppField name="slug">
            {(field) => (
              <field.TextField
                label="Slug"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                hint={`The name of this project in links. If you change it, links with ${project.slug} still work.`}
              />
            )}
          </form.AppField>
          <form.SubmitButton className="w-auto px-5">Save</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
    </Section>
  )
}

function DeleteProject({ project }: { project: Project }) {
  const remove = useDeleteProject(project)
  return (
    <Section
      id="delete"
      className="scroll-mt-20"
      title="Delete project"
      note={
        <>
          All of its API keys, alert rules, issues and traces are gone for good. Apps that still send data
          will be rejected.
          {!project.sample && (
            <>
              {' '}
              To be able to bring it back, <TextLink to="/settings/export">export it first</TextLink>.
            </>
          )}
        </>
      }
    >
      <ConfirmButton
        variant="destructive"
        size="lg"
        disabled={remove.isPending}
        title={`Delete ${project.name}?`}
        description="All data in this project will be deleted. This can't be undone."
        action="Delete project"
        typeToConfirm={project.sample ? undefined : project.name}
        onConfirm={() => remove.mutate()}
      >
        Delete project
      </ConfirmButton>
    </Section>
  )
}
