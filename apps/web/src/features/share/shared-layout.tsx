import type { SharedPage } from '@vitthas/contracts'
import type { ReactNode } from 'react'
import { BrandMark } from '~/components/shell/brand-mark'
import { ViewSwitch } from '~/components/shell/view-switch'
import { EmptyState } from '~/components/states'
import { BrokenLinkIcon } from '~/icons'
import { dateTime, day } from '~/lib/format'
import { SharedView } from '~/lib/shared-view'

type SharedLayoutProps = { page: Omit<SharedPage, 'content'>; children: ReactNode }

/** The only thing its readers can open, so it has no menu and says where it comes from. */
export const SharedLayout = ({ page: { project, createdAt, expiresAt }, children }: SharedLayoutProps) => (
  <SharedView value={true}>
    <header className="border-b">
      <div className="page-column flex min-h-13 flex-wrap items-center gap-x-4 gap-y-1 py-2">
        <p className="flex items-center gap-2.5 font-semibold">
          <BrandMark /> Vitthas
        </p>
        <p className="min-w-0 flex-1 text-xs text-muted-foreground max-sm:order-last max-sm:basis-full">
          A copy from {project}, made on {dateTime(createdAt)}. Works until {day(expiresAt)}.
        </p>
        <ViewSwitch className="h-8 max-sm:ml-auto" />
      </div>
    </header>
    <main className="page-column pt-8 pb-24 lg:pt-10">{children}</main>
  </SharedView>
)

export const SharedPageGone = () => (
  <main className="page-column py-24">
    <EmptyState picture={BrokenLinkIcon} title={<h1>This link no longer works</h1>}>
      It has expired, or someone deleted it. Ask the person who sent it for a new one.
    </EmptyState>
  </main>
)
