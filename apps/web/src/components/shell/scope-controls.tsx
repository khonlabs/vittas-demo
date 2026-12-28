import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { isLive, pause } from '@vittas/core/time-range'
import { frameworkLabel } from '@vittas/semantics'
import { cn } from 'cn'
import { useSyncExternalStore } from 'react'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { useCopyLink } from '~/hooks/use-copy-link'
import { CheckIcon, LinkIcon } from '~/icons'
import { useClock, useProject, useScope, useSetScope } from '~/lib/scope'
import type { ScopeSearch } from '~/lib/search'
import { RangePicker } from './range-picker'

type ScopeControlsProps = { environment?: boolean; range?: boolean; service?: boolean }

const SELECT =
  'h-8! max-w-42 min-w-0 max-lg:max-w-none max-lg:flex-1 max-sm:gap-1 max-sm:px-2 lg:max-xl:max-w-30'
const ALL_ENVIRONMENTS = 'All environments'

/** What every page with numbers is filtered by. */
export function ScopeControls({ environment, range, service }: ScopeControlsProps) {
  // Most projects have one, and then there is nothing to choose
  const several = useProject().environments.length > 1
  return (
    <search aria-label="Filters" className="flex shrink-0 items-center gap-1.5 max-lg:w-full">
      {environment && several && <EnvironmentSelect />}
      {service && <ServiceSelect />}
      {range && (
        <>
          <RangePicker isShort={several} />
          <LiveToggle />
          <CopyView />
        </>
      )}
    </search>
  )
}

function EnvironmentSelect() {
  const { environments } = useProject()
  const { environment } = useScope()
  const setScope = useSetScope()
  return (
    <Select value={environment} onValueChange={(next) => next && setScope({ environment: next })}>
      <SelectTrigger aria-label="Environment" className={SELECT}>
        <SelectValue>
          <span className="truncate">{environment === 'all' ? ALL_ENVIRONMENTS : environment}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false} className="min-w-52">
        <SelectItem value="all" className="h-9">
          {ALL_ENVIRONMENTS}
        </SelectItem>
        {environments.map((name) => (
          <SelectItem key={name} value={name} className="h-9">
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ServiceSelect() {
  const { services } = useProject()
  const { service } = useScope()
  const setScope = useSetScope()
  return (
    <Select value={service} onValueChange={(next) => next && setScope({ service: next })}>
      <SelectTrigger aria-label="Service" className={SELECT}>
        <SelectValue>
          <span className="truncate">{service === 'all' ? 'All services' : service}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false} className="min-w-52">
        <SelectItem value="all" className="h-9">
          All services
        </SelectItem>
        {services.map(({ id, framework }) => (
          <SelectItem key={id} value={id} className="h-9">
            {id} <span className="text-muted-foreground">{frameworkLabel(framework)}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** Something on the page still shows what it had, because reading it again failed. */
function useIsBehind() {
  const cache = useQueryClient().getQueryCache()
  return useSyncExternalStore(
    (onChange) => cache.subscribe(onChange),
    () => cache.findAll({ type: 'active' }).some(({ state }) => state.error && state.data !== undefined),
    () => false,
  )
}

const LIVE_STATES = {
  live: {
    label: 'Live',
    look: 'animate-pulse bg-good-ink',
    hint: 'New data shows by itself. Click to hold the page still.',
  },
  behind: {
    label: 'Not live',
    look: 'bg-warn-ink',
    hint: "Can't read new data, so some numbers are from before. Vittas keeps trying.",
  },
  paused: {
    label: 'Paused',
    look: 'border border-muted-foreground',
    hint: 'Click to show new data again.',
  },
}

/** Keeps the page up with the clock, or holds it where it is. */
function LiveToggle() {
  const { range } = useScope()
  const { pause, resume } = useClock()
  const live = isLive(range)
  const behind = useIsBehind()
  const { label, look, hint } = LIVE_STATES[!live ? 'paused' : behind ? 'behind' : 'live']
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="outline"
            aria-pressed={live}
            aria-label={live && behind ? 'Live, but new data fails to load' : 'Live'}
            className="h-8 gap-2 px-2.5 max-sm:w-8 max-sm:px-0 lg:max-xl:w-8 lg:max-xl:px-0"
            onClick={live ? pause : resume}
          />
        }
      >
        <span aria-hidden className={cn('size-2', look)} />
        {/* Every word takes the room of the longest one, so nothing moves */}
        <span
          aria-hidden
          className={cn('grid text-left max-sm:hidden lg:max-xl:hidden', !live && 'text-muted-foreground')}
        >
          {Object.values(LIVE_STATES).map((state) => (
            <span
              key={state.label}
              className={cn('col-start-1 row-start-1', state.label !== label && 'invisible')}
            >
              {state.label}
            </span>
          ))}
        </span>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}

/** A live range means something else tomorrow, so the link holds the moment that is on the screen. */
function CopyView() {
  const router = useRouter()
  const { range } = useScope()
  const { copied, copyLink } = useCopyLink()
  const copy = () => {
    const { href } = router.buildLocation({
      to: '.',
      search: (prev: ScopeSearch) => ({ ...prev, range: isLive(range) ? pause(range) : range }),
    })
    void copyLink(href, 'It opens this page with the same filters and the same moment.')
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button variant="outline" size="icon" aria-label="Copy a link to this view" onClick={copy} />}
      >
        {copied ? <CheckIcon /> : <LinkIcon />}
      </TooltipTrigger>
      <TooltipContent>Copy a link to this view</TooltipContent>
    </Tooltip>
  )
}
