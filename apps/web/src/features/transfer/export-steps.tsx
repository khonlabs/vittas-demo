import { useMutation, useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { ExportInputSchema, type ExportStatus } from '@vittas/contracts'
import type { ReactNode } from 'react'
import { z } from 'zod'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { Progress } from '~/components/progress'
import { Button } from '~/components/ui/button'
import { Checkbox } from '~/components/ui/checkbox'
import { FieldError } from '~/components/ui/field'
import { Label } from '~/components/ui/label'
import { api, type Exported } from '~/lib/api'
import { count, int } from '~/lib/format'
import { queries } from '~/lib/queries'
import { telemetryNote } from './telemetry-note'

const NewExportSchema = ExportInputSchema.extend({ repeated: z.string() }).refine(
  ({ password, repeated }) => password === repeated,
  { path: ['repeated'], error: 'This is not the same password' },
)

type FileProps = {
  of: Exported
  /** Why the file needs a password */
  secrets: string
  /** What does not come along */
  leftOut: string
}

type ExportStepsProps = FileProps & {
  /** What people can do once they have the file */
  children: ReactNode
}

/** Choose a password, then download the file. `children` is what comes after that. */
export function ExportSteps({ children, ...file }: ExportStepsProps) {
  const start = useMutation({
    mutationFn: ({ password, telemetry }: z.infer<typeof NewExportSchema>) =>
      api.startExport(file.of, { password, telemetry }),
    onSuccess: ({ id }) => {
      const link = document.createElement('a')
      link.href = api.exportFileUrl(id)
      link.download = ''
      link.click()
    },
  })
  if (!start.data)
    return <NewExport {...file} error={start.error} onSubmit={(input) => start.mutateAsync(input)} />
  return (
    <ExportProgress id={start.data.id} onAgain={start.reset}>
      {children}
    </ExportProgress>
  )
}

type NewExportProps = FileProps & {
  error: Error | null
  onSubmit: (input: z.infer<typeof NewExportSchema>) => Promise<unknown>
}

function NewExport({ of, secrets, leftOut, error, onSubmit }: NewExportProps) {
  const { data: contents } = useSuspenseQuery(queries.exportContents(of))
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
              hint={`At least 10 characters. ${secrets} Nobody can open it without this password, not even you.`}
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
                  {telemetryNote(contents)}
                  {contents.telemetry && contents.telemetry.records > 0 && ' They are most of the file.'}
                </span>
              </span>
            </Label>
          )}
        </form.AppField>
        <form.SubmitButton className="w-auto px-5">Export</form.SubmitButton>
        <p className="text-xs text-pretty text-muted-foreground">{leftOut}</p>
      </form.FormBody>
    </form.AppForm>
  )
}

type ExportProgressProps = { id: string; onAgain: () => void; children: ReactNode }

function ExportProgress({ id, onAgain, children }: ExportProgressProps) {
  const { data: status, error } = useQuery({ ...queries.exportStatus(id), throwOnError: false })
  return (
    <div className="max-w-xl space-y-5">
      {error ? <FieldError>{error.message}</FieldError> : status && <Status {...status}>{children}</Status>}
      {(error || status?.state === 'done' || status?.state === 'failed') && (
        <Button variant="outline" size="lg" className="h-10 px-5" onClick={onAgain}>
          Export again
        </Button>
      )}
    </div>
  )
}

function Status({ state, records, total, children }: ExportStatus & { children: ReactNode }) {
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
        {children}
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
