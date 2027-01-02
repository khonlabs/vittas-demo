import type { StackFrame } from '@vittas/contracts'
import { wasChanged } from '@vittas/core/changed-files'
import { cn } from 'cn'
import { FileIcon } from '~/icons'

type ChangedFilesProps = {
  files: string[]
  /** Where the code failed. A changed file that is in it stands out. */
  stack?: StackFrame[]
}

/** The files that a deploy changed, which only CI can report. */
export function ChangedFiles({ files, stack = [] }: ChangedFilesProps) {
  if (files.length === 0) return null
  return (
    <ul className="mt-3 space-y-1 text-xs">
      {files.map((file) => {
        const inStack = stack.some((frame) => frame.inApp && wasChanged(frame.file, [file]))
        return (
          <li key={file} className="flex items-start gap-2">
            <FileIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-wrap gap-x-2 gap-y-1">
              <span className={cn('wrap-anywhere', inStack && 'font-medium')}>{file}</span>
              {inStack && <span className="bg-warn-soft px-1.5 text-warn-ink">In the stack trace</span>}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
