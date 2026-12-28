import { useMutation } from '@tanstack/react-query'
import { type Project, RenameProjectInputSchema } from '@vittas/contracts'
import { toast } from 'sonner'
import { ConfirmButton } from '~/components/confirm-button'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { PageHeader, Section, TextLink } from '~/components/page'
import { useDeleteProject } from '~/features/projects/use-delete-project'
import { api } from '~/lib/api'
import { useProject } from '~/lib/scope'
import { HealthChecks } from './health-checks'
import { MoveProject } from './move-project'
import { PublicLinks } from './public-links'

export function ProjectSettingsPage() {
  const project = useProject()
  return (
    // A half-typed name belongs to the previous project
    <div key={project.id}>
      <PageHeader
        title="This project"
        note="Its name, which requests count, what is public, and how to move or delete it."
      />
      <div className="space-y-section">
        <RenameProject project={project} />
        <HealthChecks project={project.slug} />
        <PublicLinks project={project.slug} />
        {!project.sample && <MoveProject project={project} />}
        <DeleteProject project={project} />
      </div>
    </div>
  )
}

function RenameProject({ project }: { project: Project }) {
  const rename = useMutation({
    mutationFn: (input: { name: string }) => api.renameProject(project.slug, input),
    onSuccess: () => toast.success('Name saved'),
  })
  const form = useAppForm({
    defaultValues: { name: project.name },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: RenameProjectInputSchema },
    onSubmit: ({ value }) => rename.mutateAsync(value).catch(() => {}),
  })
  return (
    <Section title="Project name">
      <form.AppForm>
        <form.FormBody error={rename.error} className="max-w-xl space-y-5">
          <form.AppField name="name">
            {(field) => (
              <field.TextField
                label="Name"
                autoComplete="off"
                hint={`Links keep using ${project.slug}, so the ones you have shared still work.`}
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
