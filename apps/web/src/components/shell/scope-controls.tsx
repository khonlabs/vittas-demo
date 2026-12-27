import { useRouter } from '@tanstack/react-router'
import { isLive, pause } from '@vitthas/core/time-range'
import { frameworkLabel } from '@vitthas/semantics'
import { cn } from 'cn'
import { Button } from '~/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '~/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { useCopyLink } from '~/hooks/use-copy-link'
import { CheckIcon, LinkIcon } from '~/icons'
import { useClock, useProject, useScope, useSetScope } from '~/lib/scope'
import type { ScopeSearch } from '~/lib/search'
import { RangePicker } from './range-picker'

type ScopeControlsProps = { range?: boolean; service?: boolean }

/** What every page with numbers is filtered by. */
export const ScopeControls = ({ range, service }: ScopeControlsProps) => (
  <search aria-label="Filters" className="flex shrink-0 items-center gap-1.5 max-lg:w-full">
    {service && <ServiceSelect />}
    {range && (
      <>
        <RangePicker />
        <LiveToggle />
        <CopyView />
      </>
    )}
  </search>
)

function ServiceSelect() {
  const { services } = useProject()
  const { service } = useScope()
  const setScope = useSetScope()
  return (
    <Select value={service} onValueChange={(next) => next && setScope({ service: next })}>
      <SelectTrigger aria-label="Service" className="h-8! max-w-40 min-w-0 max-lg:max-w-none max-lg:flex-1">
        <SelectValue className="truncate">{service === 'all' ? 'All services' : service}</SelectValue>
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

/** Keeps the page up with the clock, or holds it where it is. */
function LiveToggle() {
  const { range } = useScope()
  const { pause, resume } = useClock()
  const live = isLive(range)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="outline"
            aria-pressed={live}
            aria-label="Live"
            className="h-8 gap-2 px-2.5 max-sm:w-8 max-sm:px-0"
            onClick={live ? pause : resume}
          />
        }
      >
        <span
          aria-hidden
          className={cn('size-2', live ? 'animate-pulse bg-good-ink' : 'border border-muted-foreground')}
        />
        {/* Both words take the room of the longer one, so nothing moves */}
        <span aria-hidden className="grid text-left max-sm:hidden">
          <span className={cn('col-start-1 row-start-1', !live && 'invisible')}>Live</span>
          <span className={cn('col-start-1 row-start-1 text-muted-foreground', live && 'invisible')}>
            Paused
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {live ? 'New data shows by itself. Click to hold the page still.' : 'Click to show new data again.'}
      </TooltipContent>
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
