import { useStore } from '@tanstack/react-form'
import { useMutation } from '@tanstack/react-query'
import { BYTES_PER_GB, type Disk, type Retention, RetentionSchema, type Storage } from '@vittas/contracts'
import { dayName, dayOf } from '@vittas/core/month'
import { forecastStorage, maxSizeOf, partsToDelete, sizeOf } from '@vittas/core/retention'
import { useState } from 'react'
import { toast } from 'sonner'
import { Choice, useAppForm, validateOnSubmit } from '~/components/form'
import { Segmented } from '~/components/segmented'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { api } from '~/lib/api'
import { bytes, count } from '~/lib/format'

/** What these settings would delete from what is stored now. The worker uses the same rules. */
function effectOf(retention: Retention, storage: Storage) {
  const deletedWith = (values: Retention) =>
    partsToDelete(storage, values, maxSizeOf(values, storage.disk), storage.at)
  const { whole, others } = deletedWith(retention)
  const partly = deletedWith(storage.retention).others.map(({ part }) => part)
  // Days that only keep the projects that were imported lately, and nobody knows yet how much that is
  const more = others.map(({ part }) => part).filter((part) => !partly.includes(part))
  const left = storage.parts.filter((part) => part.table === 'requests' && !whole.includes(part))
  const deletedBytes = sizeOf([...whole, ...more])
  return {
    deletedBytes,
    /** Ready to show */
    size: `${more.length > 0 ? 'up to ' : ''}${bytes(deletedBytes)}`,
    /** Null when no request is left, or there was none */
    since: left.length > 0 ? dayName(dayOf(Math.min(...left.map(({ from }) => from)))) : null,
  }
}
type Effect = ReturnType<typeof effectOf>

/** A limit that the disk can't hold would never delete anything. */
const fitsOn = ({ totalBytes }: Disk) =>
  RetentionSchema.refine(({ maxBytes }) => maxBytes === null || maxBytes <= totalBytes, {
    path: ['maxBytes'],
    error: `The disk only has ${bytes(totalBytes)}`,
  })

export function RetentionForm({ storage }: { storage: Storage }) {
  const { retention, disk } = storage
  const schema = fitsOn(disk)
  /** Settings that delete something are only saved after a second look */
  const [asking, setAsking] = useState<Retention | null>(null)
  const save = useMutation({
    mutationFn: api.saveRetention,
    onSuccess: (_, saved) => {
      form.reset(saved)
      toast.success('Saved. Old data is deleted within 10 minutes.')
    },
  })
  const form = useAppForm({
    defaultValues: retention,
    validationLogic: validateOnSubmit,
    validators: { onDynamic: schema },
    onSubmit: async ({ value }) => {
      if (effectOf(value, storage).deletedBytes > 0) setAsking(value)
      else await save.mutateAsync(value).catch(() => {})
    },
  })
  const values = useStore(form.store, (state) => state.values)
  const unchanged = useStore(form.store, (state) => state.isDefaultValue)
  const valid = schema.safeParse(values).data
  const half = maxSizeOf({ ...retention, maxBytes: null }, disk)
  return (
    <form.AppForm>
      <form.FormBody error={save.error} className="max-w-xl space-y-5">
        <form.AppField name="detailDays">
          {(field) => (
            <field.NumberField
              label="Requests, traces, errors and logs"
              unit="days"
              min={1}
              hint="After this, a request can no longer be opened."
            />
          )}
        </form.AppField>
        <form.AppField name="numberDays">
          {(field) => (
            <field.NumberField
              label="Metrics and counts"
              unit="days"
              min={1}
              hint="They are much smaller, so they can stay longer."
            />
          )}
        </form.AppField>
        <form.AppField name="maxBytes">
          {(field) => (
            <>
              <Choice label="Size limit">
                <Segmented
                  label="Size limit"
                  value={field.state.value === null ? 'half' : 'own'}
                  onChange={(choice) =>
                    field.handleChange(
                      choice === 'half' ? null : Math.ceil(half / BYTES_PER_GB) * BYTES_PER_GB,
                    )
                  }
                  options={[
                    { value: 'half', label: `Half of the disk, ${bytes(half)}` },
                    { value: 'own', label: 'My own' },
                  ]}
                />
              </Choice>
              {field.state.value !== null && (
                <field.NumberField
                  label="At most"
                  unit="GB"
                  perUnit={BYTES_PER_GB}
                  min={1}
                  step="any"
                  hint={`The disk has ${bytes(disk.totalBytes)}. ClickHouse needs some of it free to work.`}
                />
              )}
            </>
          )}
        </form.AppField>
        <p aria-live="polite" className="min-h-10 text-pretty">
          {valid && <Outcome retention={valid} storage={storage} unchanged={unchanged} />}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <form.SubmitButton disabled={unchanged || save.isPending} className="w-auto px-5">
            Save
          </form.SubmitButton>
          {!unchanged && (
            <Button variant="ghost" size="lg" onClick={() => form.reset()}>
              Reset
            </Button>
          )}
        </div>
      </form.FormBody>
      <Dialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        {asking && <DeleteDialog effect={effectOf(asking, storage)} onConfirm={() => save.mutate(asking)} />}
      </Dialog>
    </form.AppForm>
  )
}

type OutcomeProps = { retention: Retention; storage: Storage; unchanged: boolean }

/** What the settings mean in days and bytes, while they are being changed */
function Outcome({ retention, storage, unchanged }: OutcomeProps) {
  const { disk, at } = storage
  const limit = maxSizeOf(retention, disk)
  const expected = forecastStorage(storage, retention, limit, at)
  const { deletedBytes, size } = effectOf(retention, storage)
  const room = sizeOf(storage.parts) + disk.freeBytes
  return (
    <>
      {!expected
        ? 'How much disk this takes can be estimated after one full day of data.'
        : expected.days < retention.detailDays
          ? `At the current pace, the size limit comes first. It has room for ${expected.days < 1 ? 'less than a day' : `about ${count(expected.days, 'day')}`} of requests.`
          : `At the current pace, this takes about ${bytes(expected.bytes)}.`}
      {limit > room && (
        <span className="text-warn-ink">
          {' '}
          Something else takes much of this disk, so it would be full before the size limit of {bytes(
            limit,
          )}{' '}
          comes. Choose less than {bytes(room)}.
        </span>
      )}
      {!unchanged && deletedBytes > 0 && (
        <strong className="font-medium text-foreground"> Saving deletes {size} of old data.</strong>
      )}
    </>
  )
}

function DeleteDialog({ effect: { size, since }, onConfirm }: { effect: Effect; onConfirm: () => void }) {
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle className="leading-snug">Delete {size} of old data?</DialogTitle>
        <DialogDescription>
          {since && `Requests will go back to ${since}. `}
          This is for every organization on this server, and can't be undone.
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Keep it</DialogClose>
        <DialogClose render={<Button variant="destructive" onClick={onConfirm} />}>
          Save and delete
        </DialogClose>
      </DialogFooter>
    </DialogContent>
  )
}
