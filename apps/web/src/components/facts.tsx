import type { ReactNode } from 'react'
import type { Icon } from '~/icons'

/** The few key facts to see before the details, in one card. It fits its place, which can be a narrow side panel. */
export const Facts = ({ children }: { children: ReactNode }) => (
  <div className="@container">
    <dl className="grid grid-cols-2 gap-px overflow-hidden border bg-border @3xl:grid-cols-4">{children}</dl>
  </div>
)

type FactProps = { label: string; icon: Icon; children: ReactNode }

export const Fact = ({ label, icon: Icon, children }: FactProps) => (
  <div className="min-w-0 bg-card p-4">
    <dt className="flex items-start justify-between gap-2 text-xs text-muted-foreground">
      {label} <Icon />
    </dt>
    <dd className="mt-1.5 text-base font-semibold [&_*]:whitespace-normal">{children}</dd>
  </div>
)
