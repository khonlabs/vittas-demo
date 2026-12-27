import { createFormHook, createFormHookContexts, revalidateLogic } from '@tanstack/react-form'
import { cn } from 'cn'
import { type ComponentProps, type FormEvent, type ReactNode, useId } from 'react'
import { Button } from '~/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel, FieldTitle } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '~/components/ui/input-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Slider } from '~/components/ui/slider'
import { Textarea } from '~/components/ui/textarea'

const { fieldContext, formContext, useFieldContext, useFormContext } = createFormHookContexts()

type FrameProps = { label: string; hint?: ReactNode }

/** The label, hint and problem of one field. The problem replaces the hint, so the page barely moves. */
function FieldFrame({ label, hint, children }: FrameProps & { children: (control: object) => ReactNode }) {
  const field = useFieldContext()
  const id = useId()
  const [error] = field.state.meta.errors as { message: string }[]
  return (
    <Field data-invalid={!!error} className="gap-1.5">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {children({
        id,
        name: field.name,
        'aria-invalid': !!error,
        'aria-describedby': error || hint ? `${id}-note` : undefined,
      })}
      {error ? (
        <FieldError id={`${id}-note`}>{error.message}</FieldError>
      ) : (
        hint && <FieldDescription id={`${id}-note`}>{hint}</FieldDescription>
      )}
    </Field>
  )
}

type InputProps = Omit<ComponentProps<'input'>, 'value' | 'onChange'>

function TextField({ label, hint, ...props }: FrameProps & InputProps) {
  const field = useFieldContext<string>()
  return (
    <FieldFrame label={label} hint={hint}>
      {(control) => (
        <Input
          {...props}
          {...control}
          value={field.state.value}
          onChange={(event) => field.handleChange(event.target.value)}
          className="h-10"
        />
      )}
    </FieldFrame>
  )
}

/** The browser keeps the name of the file, so this only reports a new one. */
function FileField({ label, hint }: FrameProps) {
  const field = useFieldContext<File | null>()
  return (
    <FieldFrame label={label} hint={hint}>
      {(control) => (
        <Input
          {...control}
          type="file"
          onChange={(event) => field.handleChange(event.target.files?.[0] ?? null)}
          className="h-10 file:mr-3 file:h-full"
        />
      )}
    </FieldFrame>
  )
}

type NumberFieldProps = FrameProps &
  InputProps & {
    unit?: string
    /** For a value kept as a whole number of something smaller, such as bytes for a field in GB: how many there are in one `unit` */
    perUnit?: number
  }

/** An empty field is NaN, which the schema rejects. */
function NumberField({ label, hint, unit, perUnit, ...props }: NumberFieldProps) {
  const field = useFieldContext<number>()
  const typed = perUnit ? field.state.value / perUnit : field.state.value
  return (
    <FieldFrame label={label} hint={hint}>
      {(control) => (
        <InputGroup className="h-10">
          <InputGroupInput
            inputMode="decimal"
            {...props}
            {...control}
            type="number"
            value={Number.isNaN(typed) ? '' : typed}
            onChange={({ target: { valueAsNumber } }) =>
              field.handleChange(perUnit ? Math.round(valueAsNumber * perUnit) : valueAsNumber)
            }
          />
          {unit && (
            <InputGroupAddon align="inline-end">
              <InputGroupText>{unit}</InputGroupText>
            </InputGroupAddon>
          )}
        </InputGroup>
      )}
    </FieldFrame>
  )
}

/** A field picked with buttons, such as `Segmented`, which has the name of the group already. */
export function Choice({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <Field className="gap-1.5">
      <FieldTitle aria-hidden>{label}</FieldTitle>
      {children}
      {error && <FieldError>{error}</FieldError>}
    </Field>
  )
}

type AreaProps = Omit<ComponentProps<'textarea'>, 'value' | 'onChange'>

function TextAreaField({ label, hint, className, ...props }: FrameProps & AreaProps) {
  const field = useFieldContext<string>()
  return (
    <FieldFrame label={label} hint={hint}>
      {(control) => (
        <Textarea
          {...props}
          {...control}
          value={field.state.value}
          onChange={(event) => field.handleChange(event.target.value)}
          className={cn('font-mono', className)}
        />
      )}
    </FieldFrame>
  )
}

/** A list with one item per line. Empty lines stay while typing, so the schema has to drop them. */
function LinesField({ label, hint, className, ...props }: FrameProps & AreaProps) {
  const field = useFieldContext<string[]>()
  return (
    <FieldFrame label={label} hint={hint}>
      {(control) => (
        <Textarea
          {...props}
          {...control}
          value={field.state.value.join('\n')}
          onChange={(event) => field.handleChange(event.target.value.split('\n'))}
          className={cn('font-mono', className)}
        />
      )}
    </FieldFrame>
  )
}

type SelectFieldProps<T extends string> = FrameProps & {
  /** Every value it can have, in the order they are shown */
  options: Record<T, { label: string }>
  /** For a choice that changes more than its own field */
  onChange?: (value: T) => void
}

function SelectField<T extends string>({ label, hint, options, onChange }: SelectFieldProps<T>) {
  const field = useFieldContext<T>()
  return (
    <FieldFrame label={label} hint={hint}>
      {(control) => (
        <Select
          value={field.state.value}
          onValueChange={(value) => value && (onChange ?? field.handleChange)(value)}
        >
          <SelectTrigger {...control} className="h-10! w-full">
            <SelectValue>{options[field.state.value].label}</SelectValue>
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {(Object.keys(options) as T[]).map((value) => (
              <SelectItem key={value} value={value} className="h-9">
                {options[value].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </FieldFrame>
  )
}

type SliderFieldProps = {
  label: string
  min: number
  max: number
  step?: number
  /** The value as shown next to the label. */
  format: (value: number) => string
  /** The value as a screen reader says it. */
  spoken: (value: number) => string
}

function SliderField({ label, format, spoken, ...range }: SliderFieldProps) {
  const field = useFieldContext<number>()
  return (
    <div>
      <p className="mb-3 flex justify-between gap-4">
        {label} <strong className="font-semibold tabular-nums">{format(field.state.value)}</strong>
      </p>
      <Slider
        {...range}
        aria-label={label}
        valueText={spoken}
        value={[field.state.value]}
        onValueChange={(value) => field.handleChange([value].flat()[0]!)}
      />
    </div>
  )
}

/** One form. Enter submits it, and problems from the server show above the button. */
function FormBody({
  error,
  className,
  children,
}: {
  error?: Error | null
  className?: string
  children: ReactNode
}) {
  const form = useFormContext()
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    // A dialog can have a form of its own and be opened from this one. React would submit both.
    event.stopPropagation()
    const element = event.currentTarget
    void form.handleSubmit().then(() => element.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
  }
  return (
    <form noValidate method="post" onSubmit={onSubmit} className={className}>
      {children}
      {error && <FieldError className="bg-critical-soft px-3 py-2">{error.message}</FieldError>}
    </form>
  )
}

type SubmitButtonProps = { disabled?: boolean; className?: string; children: ReactNode }

function SubmitButton({ disabled, className, children }: SubmitButtonProps) {
  const form = useFormContext()
  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(submitting) => (
        <Button
          type="submit"
          className={cn('h-10 w-full text-sm', className)}
          focusableWhenDisabled
          disabled={disabled || submitting}
        >
          {children}
        </Button>
      )}
    </form.Subscribe>
  )
}

/** Every form uses the API's schema. It checks on submit first, then on every change. */
export const { useAppForm, withForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: {
    TextField,
    FileField,
    NumberField,
    TextAreaField,
    LinesField,
    SelectField,
    SliderField,
  },
  formComponents: { FormBody, SubmitButton },
})
export const validateOnSubmit = revalidateLogic()
