import { UPTIME_INTERVALS, type UptimeCheckInput, UptimeCheckInputSchema } from '@vitthas/contracts'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { Segmented } from '~/components/segmented'
import { useAddCheck } from './use-uptime-mutations'

const NEW_CHECK: UptimeCheckInput = { url: '', intervalMinutes: 1 }

export function AddCheck() {
  const add = useAddCheck()
  const form = useAppForm({
    defaultValues: NEW_CHECK,
    validationLogic: validateOnSubmit,
    validators: { onDynamic: UptimeCheckInputSchema },
    onSubmit: ({ value, formApi }) =>
      add.mutateAsync(value).then(
        () => formApi.reset(),
        () => {},
      ),
  })
  return (
    <form.AppForm>
      <form.FormBody error={add.error} className="space-y-4">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-4">
          <div className="min-w-64 flex-1">
            <form.AppField name="url">
              {(field) => (
                <field.TextField
                  label="Address"
                  type="url"
                  inputMode="url"
                  placeholder="https://api.example.com/health"
                  autoComplete="off"
                />
              )}
            </form.AppField>
          </div>
          {/* The address has a label above it, so the rest moves down to line up with its field */}
          <div className="flex flex-wrap items-center gap-3 sm:mt-[1.375rem]">
            <form.Field name="intervalMinutes">
              {(field) => (
                <Segmented
                  label="How often to check"
                  value={String(field.state.value)}
                  onChange={(value) => field.handleChange(UPTIME_INTERVALS.find((m) => String(m) === value)!)}
                  options={UPTIME_INTERVALS.map((m) => ({
                    value: String(m),
                    label: m === 1 ? 'Every minute' : `${m} minutes`,
                  }))}
                  className="h-10"
                />
              )}
            </form.Field>
            <form.SubmitButton className="w-auto px-5">Add address</form.SubmitButton>
          </div>
        </div>
      </form.FormBody>
    </form.AppForm>
  )
}
