import { useStore } from '@tanstack/react-form'
import { useQuery } from '@tanstack/react-query'
import {
  ALERT_WINDOWS,
  AlertConditionSchema,
  type AlertInput,
  AlertInputSchema,
  type AlertMetric,
  AlertMetricSchema,
  type AlertRule,
  type Project,
} from '@vittas/contracts'
import { ALERT_METRIC_LABELS } from '@vittas/core/alert'
import { useId } from 'react'
import { defaultDestinations, DestinationPicker } from '~/components/destination-picker'
import { Choice, useAppForm, validateOnSubmit } from '~/components/form'
import { RouteSelect } from '~/components/route-select'
import { Segmented } from '~/components/segmented'
import { Stale } from '~/components/states'
import { Button } from '~/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '~/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { SheetClose, SheetFooter } from '~/components/ui/sheet'
import { useDebounced } from '~/hooks/use-debounced'
import { minutes } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useOrganization, useProject, useProjectsIn, useScope } from '~/lib/scope'
import { environmentsOf, projectsWithout, usualEnvironment } from './environments'
import { RuleChart } from './rule-chart'
import { TemplateSelect } from './template-select'
import type { AlertTemplate } from './templates'
import { useSaveAlert } from './use-alert-mutations'

type Limit = { label: string; unit: string; suggested: number; hint?: string }

/** The limit field for each metric. An address is down or not, so it has no limit to choose. */
const THRESHOLDS: Record<AlertMetric, Limit | null> = {
  p95: {
    label: 'Slower than',
    unit: 'ms',
    suggested: 1000,
    hint: 'Alerts when the slowest 5% of requests take longer than this. Also called p95.',
  },
  errorRate: { label: 'Failing more than', unit: '%', suggested: 5 },
  newError: { label: 'At least', unit: 'errors', suggested: 1 },
  down: null,
}

const ALL_TOGETHER = 'All environments together'
const LISTED = new Intl.ListFormat('en', { type: 'conjunction' })

const suggestedLimit = (metric: AlertMetric) => THRESHOLDS[metric]?.suggested ?? 1

const INITIAL: AlertInput = {
  name: '',
  metric: 'p95',
  allProjects: false,
  environment: null,
  routeId: null,
  threshold: suggestedLimit('p95'),
  windowMinutes: 15,
  destinations: [],
}

const valuesOf = ({ destinations, ...rule }: AlertRule): AlertInput => ({
  name: rule.name,
  metric: rule.metric,
  allProjects: rule.allProjects,
  environment: rule.environment,
  routeId: rule.routeId,
  threshold: rule.threshold,
  windowMinutes: rule.windowMinutes,
  destinations: destinations.map(({ id }) => id),
})

type RuleFormProps = {
  /** The rule to edit. Without it, the form creates a new one. */
  rule?: AlertRule
  /** Fills in a new rule, except for where it is sent */
  template?: AlertTemplate
  /** A new rule usually goes to the same place as the latest one */
  latest?: AlertRule
  onSaved: () => void
}

export function RuleForm({ rule, template, latest, onSaved }: RuleFormProps) {
  const routeSelect = useId()
  const project = useProject()
  const { routes, sample } = project
  const organization = useOrganization()
  const projects = useProjectsIn(organization.id).filter((other) => !other.sample)
  const watchedBy = (allProjects: boolean) => (allProjects ? projects : [project])
  const save = useSaveAlert(rule?.id, onSaved)
  const { data: found } = useQuery({ ...queries.destinations(organization.id), throwOnError: false })
  const form = useAppForm({
    defaultValues: rule
      ? valuesOf(rule)
      : {
          ...INITIAL,
          ...template?.rule,
          // One rule for the whole team is less to look after, but nobody wants to hear about sample data
          allProjects: !sample,
          environment: template?.rule.metric === 'down' ? null : usualEnvironment(watchedBy(!sample)),
          destinations: latest?.destinations.map(({ id }) => id) ?? defaultDestinations(found),
        },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: AlertInputSchema },
    onSubmit: ({ value }) => save.mutateAsync(value).catch(() => {}),
  })
  const startFrom = (chosen?: AlertTemplate) => {
    const { name, metric, threshold, windowMinutes } = chosen?.rule ?? INITIAL
    form.setFieldValue('name', name)
    // Changing the metric suggests a limit, so the limit of the template comes after it
    form.setFieldValue('metric', metric)
    form.setFieldValue('threshold', threshold)
    form.setFieldValue('windowMinutes', windowMinutes)
  }
  const values = useStore(form.store, (state) => state.values)
  const threshold = THRESHOLDS[values.metric]
  return (
    <form.AppForm>
      <form.FormBody className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-5 overflow-y-auto px-5 pb-5">
          <Preview values={values} />
          {!rule && <TemplateSelect initial={template} onChange={startFrom} />}
          <form.AppField name="name">
            {(field) => (
              <field.TextField label="Rule name" autoComplete="off" placeholder="Slow product page" />
            )}
          </form.AppField>
          <form.AppField
            name="metric"
            listeners={{
              onChange: ({ value }) => {
                form.setFieldValue('threshold', suggestedLimit(value))
                if (value === 'down') {
                  form.setFieldValue('environment', null)
                  form.setFieldValue('routeId', null)
                } else if (values.metric === 'down') {
                  form.setFieldValue('environment', usualEnvironment(watchedBy(values.allProjects)))
                }
              },
            }}
          >
            {(field) => (
              <Choice label="Watch">
                <Segmented
                  label="What to watch"
                  value={field.state.value}
                  onChange={field.handleChange}
                  options={AlertMetricSchema.options.map((value) => ({
                    value,
                    label: ALERT_METRIC_LABELS[value],
                  }))}
                />
                {field.state.value === 'down' && (
                  <FieldDescription>
                    Alerts for each address on the Uptime page that is down, and again once it is up.
                  </FieldDescription>
                )}
              </Choice>
            )}
          </form.AppField>
          {!sample && (
            <form.AppField
              name="allProjects"
              listeners={{
                onChange: ({ value }) => {
                  form.setFieldValue('routeId', null)
                  // The other choice can have other environments
                  if (values.metric !== 'down')
                    form.setFieldValue('environment', usualEnvironment(watchedBy(value)))
                },
              }}
            >
              {(field) => (
                <Choice label="Projects">
                  <Segmented
                    label="Projects"
                    value={field.state.value ? 'all' : 'one'}
                    onChange={(value) => field.handleChange(value === 'all')}
                    options={[
                      { value: 'all', label: 'All projects' },
                      { value: 'one', label: 'Only this project' },
                    ]}
                  />
                  {field.state.value && (
                    <FieldDescription>
                      Watches each project on its own, also the ones you create later.
                    </FieldDescription>
                  )}
                </Choice>
              )}
            </form.AppField>
          )}
          {threshold && (
            <form.AppField name="environment">
              {(field) => (
                <EnvironmentField
                  projects={watchedBy(values.allProjects)}
                  value={field.state.value}
                  onChange={field.handleChange}
                />
              )}
            </form.AppField>
          )}
          {!values.allProjects && threshold && (
            <form.AppField name="routeId">
              {(field) => (
                <Field className="gap-1.5">
                  <FieldLabel htmlFor={routeSelect}>Route</FieldLabel>
                  <RouteSelect
                    id={routeSelect}
                    routes={routes}
                    className="w-full"
                    value={field.state.value}
                    onChange={field.handleChange}
                  />
                </Field>
              )}
            </form.AppField>
          )}
          {threshold && (
            <div className="grid gap-5">
              <form.AppField name="threshold">
                {(field) => (
                  <field.NumberField
                    label={threshold.label}
                    unit={threshold.unit}
                    hint={threshold.hint}
                    min={0}
                  />
                )}
              </form.AppField>
              <form.AppField name="windowMinutes">
                {(field) => (
                  <Choice label="Over">
                    <Segmented
                      label="Window length"
                      value={String(field.state.value)}
                      onChange={(value) =>
                        field.handleChange(ALERT_WINDOWS.find((m) => String(m) === value)!)
                      }
                      options={ALERT_WINDOWS.map((m) => ({ value: String(m), label: minutes(m) }))}
                      className="h-10 [&_button]:h-9 [&_button]:px-1!"
                    />
                  </Choice>
                )}
              </form.AppField>
            </div>
          )}
          <form.AppField name="destinations">
            {(field) => (
              <DestinationPicker
                label="Send to"
                value={field.state.value}
                onChange={field.handleChange}
                error={field.state.meta.errors[0]?.message}
              />
            )}
          </form.AppField>
        </div>
        <SheetFooter className="flex-row justify-end border-t px-5">
          <SheetClose render={<Button variant="ghost" size="lg" />}>Cancel</SheetClose>
          <Button type="submit" size="lg" focusableWhenDisabled disabled={save.isPending}>
            {rule ? 'Save' : 'Create rule'}
          </Button>
        </SheetFooter>
      </form.FormBody>
    </form.AppForm>
  )
}

type EnvironmentFieldProps = {
  /** The ones that the rule watches */
  projects: Project[]
  /** Null for all of them together. */
  value: string | null
  onChange: (environment: string | null) => void
}

/** Shown once there is something to choose, or when the rule already is about one. */
function EnvironmentField({ projects, value, onChange }: EnvironmentFieldProps) {
  const id = useId()
  const environments = environmentsOf(projects)
  if (environments.length < 2 && value === null) return null
  const without = value === null ? [] : projectsWithout(value, projects)
  return (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={id}>Environment</FieldLabel>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="h-10! w-full">
          <SelectValue>{value ?? ALL_TOGETHER}</SelectValue>
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectItem value={null} className="h-9">
            {ALL_TOGETHER}
          </SelectItem>
          {environments.map((name) => (
            <SelectItem key={name} value={name} className="h-9">
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {without.length > 0 && (
        <FieldDescription>
          Watches nothing in {LISTED.format(without.map(({ name }) => name))}, because nothing there runs on{' '}
          {value}.
        </FieldDescription>
      )}
    </Field>
  )
}

/** Runs the rule on real past data while it is being edited, so people see how often it would alert before saving. */
function Preview({ values }: { values: AlertInput }) {
  const { project } = useScope()
  const { name } = useProject()
  const condition = AlertConditionSchema.safeParse(useDebounced(values)).data
  const { data, error, isPlaceholderData } = useQuery({
    ...queries.alertPreview(project, condition),
    throwOnError: false,
  })
  const times = data?.incidents.length ?? 0
  const when = `${values.allProjects ? `in ${name} ` : ''}in the last 24 hours`
  return (
    <div className="bg-muted p-4 [--surface:var(--muted)]">
      <p aria-live="polite" className="font-semibold">
        {!condition
          ? 'Enter a limit to see how it would have done'
          : error
            ? "Can't check past data right now, but you can still save the rule"
            : !data
              ? 'Checking the last 24 hours'
              : times
                ? `This rule would have alerted ${times === 1 ? 'once' : `${times} times`} ${when}`
                : `This rule would not have alerted ${when}`}
      </p>
      <div className="mt-2 h-[116px]">
        {condition && data && (
          <Stale active={isPlaceholderData}>
            <RuleChart rule={data.condition} series={data.series} />
          </Stale>
        )}
      </div>
    </div>
  )
}
