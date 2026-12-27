import { useStore } from '@tanstack/react-form'
import { useQuery } from '@tanstack/react-query'
import {
  BYTES_PER_GB,
  USAGE_PERCENTS,
  type UsageLimit,
  UsageLimitSchema,
  type UsageLimitState,
} from '@vitthas/contracts'
import { type ReactElement, useState } from 'react'
import { DeliveryNote } from '~/components/delivery-note'
import { defaultDestinations, DestinationPicker } from '~/components/destination-picker'
import { Choice, useAppForm, validateOnSubmit } from '~/components/form'
import { Button } from '~/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '~/components/ui/sheet'
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group'
import { queries } from '~/lib/queries'
import { useOrganization } from '~/lib/scope'
import { useUsageLimit } from './use-usage-limit'

/** The button that opens the form for the monthly limit. */
export function LimitSheet({ state, trigger }: { state: UsageLimitState; trigger: ReactElement }) {
  const [open, setOpen] = useState(false)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={trigger} />
      <SheetContent className="w-full! gap-0 sm:max-w-md!">
        <SheetHeader className="p-5">
          <SheetTitle className="text-lg font-semibold">Monthly limit</SheetTitle>
          <SheetDescription>
            How much all projects together should store in a month. Vitthas tells you when it gets close, and
            keeps receiving data above it.
          </SheetDescription>
        </SheetHeader>
        <LimitForm state={state} onDone={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  )
}

function LimitForm({ state, onDone }: { state: UsageLimitState; onDone: () => void }) {
  const { limit, delivery } = state
  const { id: organization } = useOrganization()
  const { save, remove } = useUsageLimit(organization, onDone)
  const { data: found } = useQuery({ ...queries.destinations(organization), throwOnError: false })
  const form = useAppForm({
    defaultValues:
      limit ??
      ({
        limitBytes: 10 * BYTES_PER_GB,
        percents: [80, 100],
        destinations: defaultDestinations(found),
      } satisfies UsageLimit as UsageLimit),
    validationLogic: validateOnSubmit,
    validators: { onDynamic: UsageLimitSchema },
    onSubmit: ({ value }) => save.mutateAsync(value).catch(() => {}),
  })
  const tells = useStore(form.store, ({ values }) => values.destinations.length > 0)
  return (
    <form.AppForm>
      <form.FormBody className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-5 overflow-y-auto px-5 pb-5">
          <form.AppField name="limitBytes">
            {(field) => (
              <field.NumberField label="Limit" unit="GB" perUnit={BYTES_PER_GB} min={0} step="any" />
            )}
          </form.AppField>
          <form.AppField name="destinations">
            {(field) => (
              <DestinationPicker
                label="Send messages to"
                value={field.state.value}
                onChange={field.handleChange}
                error={field.state.meta.errors[0]?.message}
              />
            )}
          </form.AppField>
          {tells && (
            <form.AppField name="percents">
              {(field) => (
                <Choice label="Send a message at" error={field.state.meta.errors[0]?.message}>
                  <ToggleGroup
                    multiple
                    variant="outline"
                    size="lg"
                    aria-label="Shares of the limit"
                    value={field.state.value.map(String)}
                    onValueChange={(value) =>
                      field.handleChange(USAGE_PERCENTS.filter((percent) => value.includes(String(percent))))
                    }
                  >
                    {USAGE_PERCENTS.map((percent) => (
                      <ToggleGroupItem
                        key={percent}
                        value={String(percent)}
                        className="min-w-14 text-muted-foreground aria-pressed:border-foreground aria-pressed:text-foreground"
                      >
                        {percent}%
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </Choice>
              )}
            </form.AppField>
          )}
          {delivery && <DeliveryNote delivery={delivery} what={`message about ${delivery.percent}%`} />}
        </div>
        <SheetFooter className="flex-row border-t px-5">
          {limit && (
            <Button
              type="button"
              variant="destructive"
              size="lg"
              className="mr-auto"
              focusableWhenDisabled
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Remove limit
            </Button>
          )}
          <Button type="button" variant="ghost" size="lg" className="ml-auto" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" size="lg" focusableWhenDisabled disabled={save.isPending}>
            Save
          </Button>
        </SheetFooter>
      </form.FormBody>
    </form.AppForm>
  )
}
