import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { MAX_SEARCH_LENGTH, type RouteRef } from '@vittas/contracts'
import { useCommandState } from 'cmdk'
import { type ReactNode, useState } from 'react'
import { RouteName } from '~/components/badges'
import { OnEnvironment } from '~/components/on-environment'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '~/components/ui/command'
import { Kbd } from '~/components/ui/kbd'
import { useDebounced } from '~/hooks/use-debounced'
import { DeployIcon, EnterIcon, ProjectIcon, RequestsIcon, RoutesIcon } from '~/icons'
import { time } from '~/lib/format'
import { KINDS } from '~/lib/issue-kinds'
import { queries } from '~/lib/queries'
import { useOrganizations, useProjectIfAny, useProjects, useScope, useSwitchProject } from '~/lib/scope'
import { useSettings } from '~/lib/settings-sections'
import { useView } from '~/lib/view'
import { useUi } from '~/stores/ui'
import { THEMES } from './themes'
import { useIssues, useSearchableNav } from './use-nav'
import { VIEWS } from './view-switch'

const TRACE_ID = /^[0-9a-f]{32}$/i

/** Every typed word must really appear. Fuzzy matching mixes up similar paths. */
const matches = (value: string, search: string) => {
  const text = value.toLowerCase()
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word))
    ? 1
    : 0
}

const textOf = ({ method, path, service }: RouteRef) => `${method} ${path} ${service}`
const searchFor = (text: string) => `search ${text}`

type CommandPaletteProps = { open: boolean; onOpenChange: (open: boolean) => void }

export default function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Search"
      description="Search pages, routes, issues, deploys and settings, or paste a trace ID"
      className="top-[18%] sm:max-w-xl"
    >
      <Palette close={() => onOpenChange(false)} />
    </CommandDialog>
  )
}

const Aside = ({ children }: { children: ReactNode }) => (
  <CommandShortcut className="truncate text-xs tracking-normal tabular-nums">{children}</CommandShortcut>
)

function MatchCount() {
  const count = useCommandState((state) => state.filtered.count)
  return (
    <p role="status" className="sr-only">
      {count === 1 ? '1 result' : `${count} results`}
    </p>
  )
}

function Palette({ close }: { close: () => void }) {
  const [query, setQuery] = useState('')
  const navigate = useNavigate()
  const project = useProjectIfAny()
  const projects = useProjects()
  const organizations = useOrganizations()
  const switchProject = useSwitchProject()
  const slug = project?.slug ?? ''
  const options = { enabled: project !== undefined, throwOnError: false }
  const issues = useIssues(project?.slug)
  const everyService = { ...useScope(), project: slug, service: 'all' }
  const errors = useQuery({ ...queries.errors(everyService), ...options })
  const deploys = useQuery({ ...queries.deploys(everyService), ...options })
  const routes = useQuery({ ...queries.routeNames(slug, useDebounced(query.trim())), ...options })
  const pages = useSearchableNav()
  const settings = Object.values(useSettings())
  const setTheme = useUi((s) => s.setTheme)
  const { setView } = useView()
  const run = (action: () => void) => () => {
    close()
    action()
  }
  const id = query.trim()
  const [marked, setMarked] = useState('')
  const [listed, setListed] = useState(routes.data)
  if (routes.data !== listed) {
    setListed(routes.data)
    // Routes come a moment after the rest, when nothing but the search for requests may have been there to mark
    const first = routes.data?.map(textOf).find((text) => matches(text, query))
    if (first && marked === searchFor(id)) setMarked(first)
  }
  return (
    <Command loop filter={matches} value={marked} onValueChange={setMarked}>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        maxLength={MAX_SEARCH_LENGTH}
        placeholder="Search or paste a trace ID"
      />
      <CommandList className="max-h-[min(26rem,55vh)]">
        <CommandEmpty>Nothing matches “{query}”</CommandEmpty>
        <CommandGroup heading="Go to">
          {pages.map(({ to, label, Icon }) => (
            <CommandItem key={to} value={`${label} ${to}`} onSelect={run(() => navigate({ to }))}>
              <Icon /> {label}
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Routes">
          {routes.data?.map((r) => (
            <CommandItem
              key={r.id}
              value={textOf(r)}
              onSelect={run(() => navigate({ to: '/routes/$routeId', params: { routeId: r.id } }))}
            >
              <RoutesIcon /> <RouteName method={r.method} path={r.path} />
              <Aside>{r.service}</Aside>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Issues">
          {issues.data?.items
            // Errors come from their own list below, which has them before the worker made an issue of them
            .filter(({ kind }) => kind !== 'error')
            .map(({ id, kind, title }) => {
              const { label, Icon } = KINDS[kind]
              return (
                <CommandItem
                  key={id}
                  value={`${title} ${label} ${id}`}
                  onSelect={run(() => navigate({ to: '/issues/$issueId', params: { issueId: id } }))}
                >
                  <Icon /> <span className="truncate">{title}</span>
                </CommandItem>
              )
            })}
          {errors.data?.map((e) => (
            <CommandItem
              key={e.fingerprint}
              value={`${e.type} ${e.message} ${e.fingerprint}`}
              onSelect={run(() =>
                navigate({ to: '/errors/$fingerprint', params: { fingerprint: e.fingerprint } }),
              )}
            >
              <KINDS.error.Icon /> <span className="shrink-0">{e.type}</span>
              <span className="truncate font-mono text-xs text-muted-foreground">{e.message}</span>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Deploys">
          {deploys.data?.map((d) => (
            <CommandItem
              key={d.id}
              value={[d.service, d.version, d.environment, d.commit, d.message].filter(Boolean).join(' ')}
              onSelect={run(() => navigate({ to: '/deploys/$deployId', params: { deployId: d.id } }))}
            >
              <DeployIcon /> {d.service} {d.version}
              <OnEnvironment name={d.environment} />
              <Aside>{time(d.ts)}</Aside>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Settings">
          {settings.flatMap(({ title, sections }) =>
            sections.map(({ to, label, Icon }) => (
              <CommandItem
                key={to}
                value={`settings ${title} ${label}`}
                onSelect={run(() => navigate({ to }))}
              >
                <Icon /> {label}
                <Aside>{title}</Aside>
              </CommandItem>
            )),
          )}
        </CommandGroup>
        <CommandGroup heading="Switch project">
          {projects
            .filter((p) => p.slug !== slug)
            .map((p) => (
              <CommandItem
                key={p.slug}
                value={`${p.name} ${p.slug} ${organizations.find((o) => o.id === p.organizationId)?.name}`}
                onSelect={run(() => switchProject(p.slug))}
              >
                <ProjectIcon /> {p.name}
                <Aside>{organizations.find((o) => o.id === p.organizationId)?.name}</Aside>
              </CommandItem>
            ))}
        </CommandGroup>
        <CommandGroup heading="View">
          {(['normal', 'advanced'] as const).map((view) => {
            const { label, Icon } = VIEWS[view]
            return (
              <CommandItem key={view} value={`view ${label}`} onSelect={run(() => setView(view))}>
                <Icon /> {label} view
              </CommandItem>
            )
          })}
        </CommandGroup>
        <CommandGroup heading="Theme">
          {THEMES.map(({ value, label, Icon }) => (
            <CommandItem key={value} value={`theme ${label} ${value}`} onSelect={run(() => setTheme(value))}>
              <Icon /> {label} theme
            </CommandItem>
          ))}
        </CommandGroup>
        {/* Always matches, so it comes last. Enter then opens the page or route that someone typed the name of. */}
        {project && id.length > 1 && (
          <CommandGroup heading="Requests">
            {TRACE_ID.test(id) ? (
              <CommandItem
                value={`trace ${id}`}
                onSelect={run(() =>
                  navigate({ to: '/traces/$traceId', params: { traceId: id.toLowerCase() } }),
                )}
              >
                <RequestsIcon /> Open trace <span className="truncate font-mono text-xs">{id}</span>
              </CommandItem>
            ) : (
              <CommandItem
                value={searchFor(id)}
                onSelect={run(() =>
                  // It says nothing about a service, so a filter of the page must not hide what it finds
                  navigate({ to: '/requests', search: { list: 'requests', q: id, service: undefined } }),
                )}
              >
                <EnterIcon /> Find requests with “{id}”
              </CommandItem>
            )}
          </CommandGroup>
        )}
      </CommandList>
      {id && <MatchCount />}
      <div className="flex items-center gap-4 border-t px-3 py-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> Move
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>↵</Kbd> Open
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>esc</Kbd> Close
        </span>
      </div>
    </Command>
  )
}
