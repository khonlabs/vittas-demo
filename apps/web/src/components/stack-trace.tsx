import type { StackFrame } from '@vitthas/contracts'
import { cn } from 'cn'
import { ChevronRightIcon } from '~/icons'
import { wasChanged } from '~/lib/changed-files'
import { count } from '~/lib/format'

type StackTraceProps = {
  frames: StackFrame[]
  /** Files that the deploy before the error changed. A frame in one of them is the first place to look. */
  filesChanged?: string[]
}

/** Library frames next to each other rarely say anything, so they fold into one line. */
function foldLibraries(frames: StackFrame[]) {
  const parts: { inApp: boolean; frames: StackFrame[] }[] = []
  for (const frame of frames) {
    const last = parts.at(-1)
    if (last?.inApp === frame.inApp) last.frames.push(frame)
    else parts.push({ inApp: frame.inApp, frames: [frame] })
  }
  return parts
}

/** Where the error was thrown first, then who called it. The line to open in an editor stands out. */
export const StackTrace = ({ frames, filesChanged = [] }: StackTraceProps) => {
  const thrownAt = frames.find(({ inApp }) => inApp)
  return (
    <ol className="divide-y border-y font-mono text-xs leading-relaxed">
      {foldLibraries(frames).map((part, index) =>
        part.inApp ? (
          part.frames.map((frame, i) => (
            // Code that calls itself is in the stack several times
            <li
              key={`${index} ${i}`}
              className={cn(
                'flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2.5',
                frame === thrownAt && 'bg-muted shadow-[inset_2px_0_var(--critical)]',
              )}
            >
              <div className="min-w-0">
                <Frame frame={frame} />
              </div>
              {wasChanged(frame.file, filesChanged) && (
                <span className="bg-warn-soft px-1.5 text-warn-ink">Changed in that deploy</span>
              )}
            </li>
          ))
        ) : (
          <li key={index}>
            <details className="group text-muted-foreground">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                <ChevronRightIcon className="transition-transform group-open:rotate-90" />
                {count(part.frames.length, 'library frame')}
              </summary>
              <ol className="space-y-2 pb-3 pl-8">
                {part.frames.map((frame, i) => (
                  <li key={i}>
                    <Frame frame={frame} />
                  </li>
                ))}
              </ol>
            </details>
          </li>
        ),
      )}
    </ol>
  )
}

const Frame = ({ frame: { fn, file, line, inApp } }: { frame: StackFrame }) => (
  <>
    <span className={inApp ? 'font-medium' : undefined}>{fn}</span>
    <span className="block [overflow-wrap:anywhere] text-muted-foreground">
      {file}:{line}
    </span>
  </>
)
