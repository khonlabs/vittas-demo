import { useMutation, useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { ExportInputSchema, type ExportStatus } from '@vittas/contracts'
import type { ReactNode } from 'react'
import { z } from 'zod'
import { CodeBlock } from '~/components/code-block'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { Section } from '~/components/page'
import { Progress } from '~/components/progress'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import { FieldError } from '~/components/ui/field'
import { Label } from '~/components/ui/label'
import { api } from '~/lib/api'
import { count, int } from '~/lib/format'
import { queries } from '~/lib/queries'
import { telemetryNote } from './telemetry-note'

const NewExportSchema = ExportInputSchema.extend({ repeated: z.string() }).refine(
  ({ password, repeated }) => password === repeated,
  { path: ['repeated'], error: 'This is not the same password' },
)

export function ExportSection() {
  const start = useMutation({
    mutationFn: ({ password, telemetry }: z.infer<typeof NewExportSchema>) =>
      api.startExport({ password, telemetry }),
    onSuccess: ({ id }) => {
      const link = document.createElement('a')
      link.href = api.exportFileUrl(id)
      link.download = ''
      link.click()
    },
  })
  return (
    <Section
      title="Export"
      note="Everything in this installation as one file: accounts, organizations, projects, settings, issues, uptime checks, alert rules and what your apps sent."
    >
      {start.data ? (
        <ExportProgress id={start.data.id} onAgain={start.reset} />
      ) : (
        <NewExport error={start.error} onSubmit={(input) => start.mutateAsync(input)} />
      )}
    </Section>
  )
}

type NewExportProps = {
  error: Error | null
  onSubmit: (input: z.infer<typeof NewExportSchema>) => Promise<unknown>
}

function NewExport({ error, onSubmit }: NewExportProps) {
  const { data: contents } = useSuspenseQuery(queries.exportContents())
  const form = useAppForm({
    defaultValues: { password: '', repeated: '', telemetry: true },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: NewExportSchema },
    onSubmit: ({ value }) => onSubmit(value).catch(() => {}),
  })
  return (
    <form.AppForm>
      <form.FormBody error={error} className="max-w-xl space-y-5">
        <form.AppField name="password">
          {(field) => (
            <field.TextField
              label="Password for the file"
              type="password"
              autoComplete="new-password"
              hint="At least 10 characters. The file has your API keys and settings, so it is encrypted. Nobody can open it without this password, not even you."
            />
          )}
        </form.AppField>
        <form.AppField name="repeated">
          {(field) => <field.TextField label="Password again" type="password" autoComplete="new-password" />}
        </form.AppField>
        <form.AppField name="telemetry">
          {(field) => (
            <Label className="items-start gap-3 text-sm leading-normal">
              <Checkbox
                className="mt-0.75"
                checked={field.state.value}
                onCheckedChange={(checked) => field.handleChange(checked)}
              />
              <span>
                <span className="block font-medium">Include traces, logs and metrics</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {telemetryNote(contents)} They are most of the file.
                </span>
              </span>
            </Label>
          )}
        </form.AppField>
        <form.SubmitButton className="w-auto px-5">Export</form.SubmitButton>
        <p className="text-xs text-pretty text-muted-foreground">
          The file leaves out open invitations, public links and connected AI assistants, because they only
          work with this installation.
        </p>
      </form.FormBody>
    </form.AppForm>
  )
}

function ExportProgress({ id, onAgain }: { id: string; onAgain: () => void }) {
  const { data: status, error } = useQuery({ ...queries.exportStatus(id), throwOnError: false })
  return (
    <div className="max-w-xl space-y-5">
      {error ? <FieldError>{error.message}</FieldError> : status && <Status {...status} />}
      {(error || status?.state === 'done' || status?.state === 'failed') && (
        <Button variant="outline" size="lg" className="h-10 px-5" onClick={onAgain}>
          Export again
        </Button>
      )}
    </div>
  )
}

function Status({ state, records, total }: ExportStatus): ReactNode {
  if (state === 'failed')
    return (
      <FieldError>
        The download stopped before the file was complete. Delete what arrived of it, then export again.
      </FieldError>
    )
  if (state === 'done')
    return (
      <div role="status" className="space-y-3">
        <p>
          <strong className="font-semibold">Vittas has sent the whole file.</strong> Once your browser has
          saved it, keep it and its password in a safe place.
        </p>
        <p>
          To take a break from Vittas, you can now remove it with all its data. Run this command in the folder
          where it is installed.
        </p>
        <CodeBlock title="Terminal" code="docker compose down --volumes" />
        <p>To come back, install Vittas again and choose Import an export on its first page.</p>
      </div>
    )
  return (
    // Apps can send more while the file is made
    <Progress label="Downloading" ratio={total > 0 ? Math.min(records / total, 1) : 0}>
      {total > 0 && `${int(Math.min(records, total))} of ${count(total, 'record')}. `}
      Your browser is saving the file. You can use other pages of Vittas meanwhile.
    </Progress>
  )
}
