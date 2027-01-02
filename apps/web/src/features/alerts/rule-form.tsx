import { useStore } from '@tanstack/react-form'
import { useQuery } from '@tanstack/react-query'
import {
  ALERT_WINDOWS,
  type AlertInput,
  AlertInputSchema,
  type AlertMetric,
  type AlertRule,
  type Project,
  type TrafficCondition,
} from '@vittas/contracts'
import { ALERT_METRIC_LABELS } from '@vittas/core/alert'
import { useId } from 'react'
import { defaultDestinations, DestinationPicker } from '~/components/destination-picker'
import { Choice, useAppForm, validateOnSubmit } from '~/components/form'
import { RouteSelect } from '~/components/route-select'
import { Segmented } from '~/components/segmented'
import { Button } from '~/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '~/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { SheetClose, SheetFooter } from '~/components/ui/sheet'
import { minutes } from '~/lib/format'
import { queries } from '~/lib/queries'
import { useOrganization, useProject, useProjectsIn } from '~/lib/scope'
import { placeOf, type Watch, watchAt, WATCHES } from './conditions'
import { environmentsOf, projectsWithout, usualEnvironment } from './environments'
import { KindPicker } from './kind-picker'
import { RulePreview } from './rule-preview'
import { TemplateSelect } from './template-select'
import type { AlertTemplate } from './templates'
import { useSaveAlert } from './use-alert-mutations'

type LimitField = { label: string; unit: string; hint?: string }

/** The limit field for each level. New issues and addresses that are down have no limit to choose. */
const LIMITS: Record<TrafficCondition['metric'], LimitField> = {
  p95: {
    label: 'Slower than',
    unit: 'ms',
    hint: 'Alerts when the slowest 5% of requests take longer than this for certain. Also called p95.',
  },
  errorRate: {
    label: 'Failing more than',
    unit: '%',
    hint: 'Alerts when there are enough failed requests to be sure, and not just bad luck.',
  },
}

const METRICS = Object.keys(WATCHES) as AlertMetric[]
const ALL_TOGETHER = 'All environments together'
const LISTED = new Intl.ListFormat('en', { type: 'conjunction' })

const valuesOf = ({ name, condition, allProjects, destinations }: AlertRule): AlertInput => ({
  name,
  condition,
  allProjects,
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
  const startingPlace = (allProjects: boolean) => ({
    environment: usualEnvironment(watchedBy(allProjects)),
    routeId: null,
  })
  const form = useAppForm({
    defaultValues: rule
      ? valuesOf(rule)
      : {
          name: template?.name ?? '',
          condition: watchAt(template?.watch ?? WATCHES.newIssue, startingPlace(!sample)),
          // One rule for the whole team is less to look after, but nobody wants to hear about sample data
          allProjects: !sample,
          destinations: latest?.destinations.map(({ id }) => id) ?? defaultDestinations(found),
        },
    validationLogic: validateOnSubmit,
    validators: { onDynamic: AlertInputSchema },
    onSubmit: ({ value }) => save.mutateAsync(value).catch(() => {}),
  })
  const values = useStore(form.store, (state) => state.values)
  const { condition } = values
  const place = placeOf(condition)
  const startWatching = (watch: Watch) =>
    form.setFieldValue('condition', watchAt(watch, place ?? startingPlace(values.allProjects)))
  const startFrom = (chosen?: AlertTemplate) => {
    form.setFieldValue('name', chosen?.name ?? '')
    startWatching(chosen?.watch ?? WATCHES.newIssue)
  }
  return (
    <form.AppForm>
      <form.FormBody className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-5 overflow-y-auto px-5 pb-5">
          <RulePreview condition={condition} allProjects={values.allProjects} />
          {!rule && <TemplateSelect initial={template} onChange={startFrom} />}
          <form.AppField name="name">
            {(field) => (
              <field.TextField label="Rule name" autoComplete="off" placeholder="Slow product page" />
            )}
          </form.AppField>
          <Choice label="Watch">
            <Segmented
              label="What to watch"
              value={condition.metric}
              onChange={(metric) => startWatching(WATCHES[metric])}
              options={METRICS.map((value) => ({ value, label: ALERT_METRIC_LABELS[value] }))}
            />
            {condition.metric === 'newIssue' && (
              <FieldDescription>
                Tells about each issue when it is new, and again when it comes back after someone resolved it.
                The first message goes out at once. What follows within 5 minutes is sent together.
              </FieldDescription>
            )}
            {condition.metric === 'down' && (
              <FieldDescription>
                Alerts for each address on the Uptime page that is down, and again once it is up.
              </FieldDescription>
            )}
          </Choice>
          {condition.metric === 'newIssue' && (
            <form.AppField name="condition.kinds">
              {(field) => (
                <KindPicker
                  value={field.state.value}
                  onChange={field.handleChange}
                  error={field.state.meta.errors[0]?.message}
                />
              )}
            </form.AppField>
          )}
          {!sample && (
            <form.AppField
              name="allProjects"
              listeners={{
                // The other choice can have other environments, and a route belongs to one project
                onChange: ({ value }) =>
                  form.setFieldValue('condition', watchAt(condition, startingPlace(value))),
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
          {place && (
            <form.AppField name="condition.environment">
              {(field) => (
                <EnvironmentField
                  projects={watchedBy(values.allProjects)}
                  value={field.state.value}
                  onChange={field.handleChange}
                />
              )}
            </form.AppField>
          )}
          {place && !values.allProjects && (
            <form.AppField name="condition.routeId">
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
          {(condition.metric === 'errorRate' || condition.metric === 'p95') && (
            <div className="grid gap-5">
              <form.AppField name="condition.threshold">
                {(field) => <field.NumberField {...LIMITS[condition.metric]} min={0} />}
              </form.AppField>
              <form.AppField name="condition.windowMinutes">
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
