import { type QuickRange, QuickRangeSchema, type Range } from '@vitthas/contracts'
import { isLive, windowOf } from '@vitthas/core/time-range'
import { ChevronDown, Clock, Pause, Play } from 'lucide-react'
import { useState } from 'react'
import { z } from 'zod'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { Segmented } from '~/components/segmented'
import { Button } from '~/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { DAY, MIN } from '~/lib/duration'
import { day, QUICK_RANGES, rangeLabel } from '~/lib/format'
import { useClock, useScope, useSetScope } from '~/lib/scope'

/** The time the page shows, and whether it keeps up with the clock. */
export function RangePicker() {
  const { range } = useScope()
  const setScope = useSetScope()
  const [open, setOpen] = useState(false)
  const choose = (next: Range) => {
    setOpen(false)
    void setScope({ range: next })
  }
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={<Button variant="outline" size="lg" className="bg-card px-3 tabular-nums" />}
          aria-label={`Time range: ${rangeLabel(range)}`}
        >
          <Clock aria-hidden className="max-sm:hidden" />
          <span className="max-sm:hidden">{rangeLabel(range)}</span>
          <span className="sm:hidden">{isLive(range) ? range : day(windowOf(range).from)}</span>
          <ChevronDown aria-hidden className="text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-88">
          <Updates className="mb-4 w-full sm:hidden" />
          <QuickRanges selected={range} onSelect={choose} />
          <CustomRange range={range} onSelect={choose} />
        </PopoverContent>
      </Popover>
      <Updates className="shrink-0 max-sm:hidden" />
    </>
  )
}

/** In the top bar, or with the ranges on a phone, where the bar has no room for it. */
function Updates({ className }: { className: string }) {
  const { range } = useScope()
  const { pause, resume } = useClock()
  return (
    <Segmented
      label="Updates"
      className={className}
      value={isLive(range) ? 'live' : 'paused'}
      onChange={(next) => (next === 'live' ? resume() : pause())}
      options={[
        { value: 'live', label: <UpdatesLabel icon={Play} text="Live" /> },
        { value: 'paused', label: <UpdatesLabel icon={Pause} text="Paused" /> },
      ]}
    />
  )
}

const UpdatesLabel = ({ icon: Icon, text }: { icon: typeof Play; text: string }) => (
  <span className="flex items-center justify-center gap-1.5">
    <Icon aria-hidden className="size-3.5" />
    {text}
  </span>
)

type QuickRangesProps = { selected: Range; onSelect: (range: QuickRange) => void }

const QuickRanges = ({ selected, onSelect }: QuickRangesProps) => (
  <section aria-labelledby="quick-range">
    <h2 id="quick-range" className="text-sm font-semibold">
      Quick range
    </h2>
    <p className="text-muted-foreground">Ends now and moves with the clock.</p>
    <div className="mt-3 grid grid-cols-3 gap-1.5">
      {QuickRangeSchema.options.map((range) => (
        <Button
          key={range}
          variant={range === selected ? 'default' : 'outline'}
          aria-pressed={range === selected}
          className="px-0"
          onClick={() => onSelect(range)}
        >
          {QUICK_RANGES[range]}
        </Button>
      ))}
    </div>
  </section>
)

/** The value of a date and time field, which has no time zone and means the one of this browser. */
const toField = (ts: number) =>
  new Date(ts - new Date(ts).getTimezoneOffset() * MIN).toISOString().slice(0, 'yyyy-mm-ddThh:mm'.length)

const FieldSchema = z
  .string()
  .min(1, 'Pick a date and a time')
  .transform((text) => new Date(text).getTime())

const CustomRangeSchema = z
  .object({ from: FieldSchema, to: FieldSchema })
  // Nothing has happened after now, and an empty end of the chart would look like an outage
  .transform(({ from, to }) => ({ from, to: Math.min(to, Date.now()) }))
  .refine(({ from }) => from <= Date.now() - MIN, { path: ['from'], error: 'Pick a start in the past' })
  .refine(({ from, to }) => to - from >= MIN, { path: ['to'], error: 'The end has to be after the start' })
  .refine(({ from, to }) => to - from <= 365 * DAY, { path: ['from'], error: 'Pick at most a year' })

type CustomRangeProps = { range: Range; onSelect: (range: Range) => void }

/** Opens with the range that is on the screen, so it only needs a small change. */
function CustomRange({ range, onSelect }: CustomRangeProps) {
  const [shown] = useState(() => windowOf(range))
  const form = useAppForm({
    defaultValues: { from: toField(shown.from), to: toField(shown.to) },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: CustomRangeSchema },
    onSubmit: ({ value }) => {
      const { from, to } = CustomRangeSchema.parse(value)
      onSelect(`${from}-${to}`)
    },
  })
  return (
    <section aria-labelledby="custom-range" className="mt-4 border-t pt-4">
      <h2 id="custom-range" className="text-sm font-semibold">
        Custom range
      </h2>
      <p className="text-muted-foreground">Stays where it is, also in a link you share.</p>
      <form.AppForm>
        <form.FormBody className="mt-3 space-y-3">
          <form.AppField name="from">
            {(field) => <field.TextField label="From" type="datetime-local" />}
          </form.AppField>
          <form.AppField name="to">
            {(field) => <field.TextField label="To" type="datetime-local" />}
          </form.AppField>
          <form.SubmitButton>Show this range</form.SubmitButton>
        </form.FormBody>
      </form.AppForm>
    </section>
  )
}
