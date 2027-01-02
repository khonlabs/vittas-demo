import { cn } from 'cn'
import type { ReactNode } from 'react'
import { WarningIcon } from '~/icons'

const TONES = {
  warn: 'bg-warn-soft text-warn-ink',
  critical: 'bg-critical-soft text-critical-ink',
}

type NoticeProps = { tone?: keyof typeof TONES; className?: string; children: ReactNode }

/** Something that people should know before they read on, and what to do about it */
export function Notice({ tone = 'warn', className, children }: NoticeProps) {
  return (
    <div className={cn('flex items-baseline gap-3 px-5 py-3', TONES[tone], className)}>
      <WarningIcon className="relative top-0.5 shrink-0" />
      <div className="flex min-w-0 grow flex-wrap items-center justify-between gap-3 text-pretty">
        {children}
      </div>
    </div>
  )
}
