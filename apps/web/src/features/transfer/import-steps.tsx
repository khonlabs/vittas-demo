import { useMutation } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import type { ImportPreview, ImportStatus, Organization } from '@vittas/contracts'
import { type ReactNode, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { List } from '~/components/page'
import { Progress } from '~/components/progress'
import { Button } from '~/components/ui/button'
import { FieldError } from '~/components/ui/field'
import { SpinnerIcon } from '~/icons'
import { api } from '~/lib/api'
import { bytes, count, date } from '~/lib/format'
import { importFile, openFile } from './import-file'
import { telemetryNote } from './telemetry-note'

type Opened = { file: File; preview: ImportPreview }
type Done = Extract<ImportStatus, { state: 'done' }>

type ImportStepsProps = {
  /** The organization that gets the projects of the file. Left out for a whole installation. */
  into?: Organization
  /** What happens to the accounts in the file, which depends on who is here already */
  accountsNote: string
  children: (done: Done) => ReactNode
}

/** Choose a file, see what is inside, then import it. `children` is what comes after that. */
export function ImportSteps({ children, ...props }: ImportStepsProps) {
  const [opened, setOpened] = useState<Opened | null>(null)
  if (!opened) return <OpenFile into={props.into} onOpened={setOpened} />
  return (
    <ImportOpened {...opened} {...props} onBack={() => setOpened(null)}>
      {children}
    </ImportOpened>
  )
}

const OpenFileSchema = z.object({
  file: z.file('Choose the file of an export'),
  password: z.string().min(1, 'Enter the password of the file'),
})

type OpenFileProps = Pick<ImportStepsProps, 'into'> & { onOpened: (opened: Opened) => void }

function OpenFile({ into, onOpened }: OpenFileProps) {
  const open = useMutation({
    mutationFn: async ({ file, password }: z.infer<typeof OpenFileSchema>) => ({
      file,
      preview: await openFile(file, password, into?.id),
    }),
    onSuccess: onOpened,
  })
  const form = useAppForm({
    defaultValues: { file: null as File | null, password: '' },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: OpenFileSchema },
    onSubmit: ({ value }) => open.mutateAsync(OpenFileSchema.parse(value)).catch(() => {}),
  })
  return (
    <form.AppForm>
      <form.FormBody error={open.error} className="max-w-xl space-y-5">
        <form.AppField name="file">
          {(field) => <field.FileField label="File" hint="Its name ends with .tar.age" />}
        </form.AppField>
        <form.AppField name="password">
          {(field) => (
            <field.TextField
              label="Password of the file"
              type="password"
              autoComplete="off"
              hint="The one that was chosen for the export. Nothing changes until you have seen what is inside."
            />
          )}
        </form.AppField>
        <form.SubmitButton className="w-auto px-5">See what is inside</form.SubmitButton>
      </form.FormBody>
    </form.AppForm>
  )
}

type ImportOpenedProps = Opened & ImportStepsProps & { onBack: () => void }

function ImportOpened({ file, preview, into, accountsNote, onBack, children }: ImportOpenedProps) {
  const [sent, setSent] = useState(0)
  // Goes on when people open another page here, so what comes after it must not need this one
  const run = useMutation({
    mutationFn: () => importFile(preview.id, file, setSent),
    onSuccess: () => toast.success('Import finished'),
  })
  const cancel = useMutation({ mutationFn: () => api.cancelImport(preview.id), onSettled: onBack })
  useBlocker({ shouldBlockFn: () => false, enableBeforeUnload: run.isPending })

  if (run.isSuccess) return children(run.data)
  if (run.isPending)
    return (
      <div className="max-w-xl space-y-5">
        {sent < file.size ? (
          <>
            <Progress label="Sending the file" ratio={sent / file.size}>
              {bytes(sent)} of {bytes(file.size)}. Keep this tab open until it is done.
            </Progress>
            <Button variant="outline" size="lg" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              Cancel
            </Button>
          </>
        ) : (
          <p role="status" className="flex items-center gap-3">
            <SpinnerIcon /> Adding everything to {into?.name ?? 'this installation'}. This can take a few
            minutes.
          </p>
        )}
      </div>
    )

  const { contents, existing, createdAt } = preview
  const isHere = (id: string) => existing.includes(id)
  const projects = contents.organizations.flatMap((organization) => organization.projects)
  const hasNew = (into ? projects : contents.organizations).some(({ id }) => !isHere(id))
  return (
    <div className="max-w-xl space-y-5">
      <p>
        Exported on {date(createdAt)}, with{' '}
        {into
          ? `${count(projects.length, 'project')} of ${contents.organizations[0]!.name}`
          : `${count(contents.accounts, 'account')} and ${count(contents.organizations.length, 'organization')}`}
        .
      </p>
      <List>
        {into
          ? projects.map(({ id, name }) => (
              // It can be in another organization
              <Found key={id} name={name} here={isHere(id) && 'In this installation already, skipped'} />
            ))
          : contents.organizations.map((organization) => (
              <Found
                key={organization.id}
                name={organization.name}
                here={isHere(organization.id) && 'Here already, stays as it is'}
              >
                {organization.projects.length > 0
                  ? organization.projects
                      .map(({ id, name }) =>
                        !isHere(organization.id) && isHere(id) ? `${name} (here already)` : name,
                      )
                      .join(', ')
                  : 'No projects'}
              </Found>
            ))}
      </List>
      {hasNew ? (
        <ul className="list-disc space-y-1.5 pl-5 text-pretty">
          <li>{accountsNote}</li>
          <li>
            {telemetryNote(contents)}
            {contents.telemetry && ' They are kept as long as new ones, counted from today.'}
          </li>
          <li>Alert rules start watching again. Apps that still have their API key can go on sending.</li>
          {into && (
            <li>
              A rule for all projects then watches every project of {into.name}, also the ones that are here
              already.
            </li>
          )}
        </ul>
      ) : (
        <p>Everything in this file is here already, so there is nothing to import.</p>
      )}
      {run.error && <FieldError className="bg-critical-soft px-3 py-2">{run.error.message}</FieldError>}
      <div className="flex flex-wrap gap-3">
        {hasNew && !run.error && (
          <Button size="lg" className="h-10 px-5" onClick={() => run.mutate()}>
            Import
          </Button>
        )}
        <Button variant="outline" size="lg" className="h-10 px-5" onClick={onBack}>
          Choose another file
        </Button>
      </div>
    </div>
  )
}

type FoundProps = {
  name: string
  /** What happens to the one that is here already */
  here: string | false
  children?: ReactNode
}

/** Something in the file, and whether it would be added */
const Found = ({ name, here, children }: FoundProps) => (
  <li className="list-row flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
    <span className="min-w-0">
      <span className="block font-medium break-words">{name}</span>
      {children && <span className="block text-xs break-words text-muted-foreground">{children}</span>}
    </span>
    {here && <span className="text-xs text-muted-foreground">{here}</span>}
  </li>
)

/** Settings are encrypted with a secret. When it was changed before the export, some of them can't be read. */
export const lostSettingsNote = ({ lostSettings }: Done) =>
  lostSettings > 0
    ? `${count(lostSettings, 'setting')} could not be read, such as the key of an email or AI service. Enter them again in the settings.`
    : null
