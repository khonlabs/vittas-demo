import { useQuery } from '@tanstack/react-query'
import { MAX_SEARCH_LENGTH, type RouteRef } from '@vittas/contracts'
import { cn } from 'cn'
import { useState } from 'react'
import { RouteName } from '~/components/badges'
import { Button } from '~/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '~/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { useDebounced } from '~/hooks/use-debounced'
import { ChevronDownIcon } from '~/icons'
import { queries } from '~/lib/queries'

type RouteSelectProps = {
  /** The project that has the routes */
  project: string
  /** The route ID, or null for all routes. */
  value: string | null
  onChange: (id: string | null) => void
  id?: string
  className?: string
}

/** What the choice of every route is called in the list */
const ALL = 'all'

/** Picks one route. An app can have too many to scroll through, so it shows the busiest ones and searches the others. */
export function RouteSelect({ project, value, onChange, id, className }: RouteSelectProps) {
  const [open, setOpen] = useState(false)
  const { data: selected, isError } = useQuery({
    ...queries.routeName(project, value ?? ''),
    enabled: value !== null,
    throwOnError: false,
  })
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            id={id}
            variant="outline"
            aria-label={id ? undefined : 'Route'}
            className={cn('max-w-full justify-between px-2.5 font-normal', className)}
          />
        }
      >
        <span className="truncate">
          {value === null ? (
            'All routes'
          ) : selected ? (
            <RouteName method={selected.method} path={selected.path} />
          ) : (
            isError && 'This route has no requests anymore'
          )}
        </span>
        <ChevronDownIcon className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent aria-label="Route" align="start" className="w-(--anchor-width) min-w-64 p-0">
        <Choices
          project={project}
          value={value}
          onChoose={(next) => {
            setOpen(false)
            onChange(next)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

type ChoicesProps = Pick<RouteSelectProps, 'project' | 'value'> & { onChoose: (id: string | null) => void }

function Choices({ project, value, onChoose }: ChoicesProps) {
  const [query, setQuery] = useState('')
  const [marked, setMarked] = useState('')
  const { data: routes = [] } = useQuery(queries.routeNames(project, useDebounced(query.trim())))
  const listed = [...(query === '' ? [ALL] : []), ...routes.map(({ id }) => id)]
  return (
    // The server has found them already, and it knows more routes than these. They come a moment after the typing, and
    // Enter picks the first one.
    <Command
      loop
      shouldFilter={false}
      value={listed.includes(marked) ? marked : (listed[0] ?? '')}
      onValueChange={setMarked}
    >
      <CommandInput
        value={query}
        onValueChange={setQuery}
        maxLength={MAX_SEARCH_LENGTH}
        placeholder="Part of a path"
      />
      <CommandList>
        <CommandEmpty>No route matches “{query}”</CommandEmpty>
        {query === '' && (
          <CommandItem value={ALL} data-checked={value === null} onSelect={() => onChoose(null)}>
            All routes
          </CommandItem>
        )}
        {routes.map((route) => (
          <CommandItem
            key={route.id}
            value={route.id}
            data-checked={route.id === value}
            onSelect={() => onChoose(route.id)}
          >
            <span className="truncate">
              <RouteName method={route.method} path={route.path} />
            </span>
            <CommandShortcut className="pl-4 tracking-normal">{serviceOf(route, routes)}</CommandShortcut>
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  )
}

/** The same path can exist in several services, such as a gateway that forwards requests. */
const serviceOf = ({ service }: RouteRef, routes: RouteRef[]) =>
  routes.some((other) => other.service !== service) && service
