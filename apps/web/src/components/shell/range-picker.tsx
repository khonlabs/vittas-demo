import { type QuickRange, QuickRangeSchema, type Range } from '@vittas/contracts'
import { isLive, windowOf } from '@vittas/core/time-range'
import { cn } from 'cn'
import { useState } from 'react'
import { z } from 'zod'
import { useAppForm, validateOnSubmit } from '~/components/form'
import { Button } from '~/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { ChevronDownIcon } from '~/icons'
import { DAY, MIN } from '~/lib/duration'
import { day, QUICK_RANGES, rangeLabel } from '~/lib/format'
import { useScope, useSetScope } from '~/lib/scope'

/** Short when it shares the header with one more select. In the middle sizes it has the room of a whole row. */
type RangePickerProps = { isShort: boolean }

/** The time the page shows. */
export function RangePicker({ isShort }: RangePickerProps) {
  const { range } = useScope()
  const setScope = useSetScope()
  const [open, setOpen] = useState(false)
  const choose = (next: Range) => {
    setOpen(false)
    void setScope({ range: next })
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button variant="outline" className="max-w-64 px-2.5 font-normal tabular-nums" />}
        aria-label={`Time range: ${rangeLabel(range)}`}
      >
        <span className={cn('truncate max-sm:hidden lg:max-xl:hidden', isShort && 'xl:hidden')}>
          {rangeLabel(range)}
        </span>
        <span className={cn('sm:max-lg:hidden', !isShort && 'xl:hidden')}>
          {isLive(range) ? range : day(windowOf(range).from)}
        </span>
        <ChevronDownIcon className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent aria-label="Time range" align="end" className="w-88">
        <QuickRanges selected={range} onSelect={choose} />
        <CustomRange range={range} onSelect={choose} />
      </PopoverContent>
    </Popover>
  )
}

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
