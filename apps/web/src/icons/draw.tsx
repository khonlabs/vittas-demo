import { cn } from 'cn'
import type { ComponentProps, ReactNode } from 'react'

export type Icon = (props: ComponentProps<'svg'>) => ReactNode

type Drawing = {
  /** Strokes. */
  line?: string
  /** Full shapes. A shape inside another one is a hole. */
  solid?: string
  /** Paler shapes behind the others. They fill up when the button or link around them is pointed at. */
  tone?: string
}

/**
 * An icon on a grid of 16 by 16, in the color of the text around it. Shapes on whole numbers are sharp at 16 px.
 * It is hidden from screen readers, because the text next to it says the same.
 */
export const draw = ({ line, solid, tone }: Drawing): Icon =>
  function DrawnIcon({ className, ...props }) {
    return (
      <svg
        aria-hidden
        width={16}
        height={16}
        viewBox="0 0 16 16"
        fill="currentColor"
        fillRule="evenodd"
        className={cn('shrink-0', className)}
        {...props}
      >
        {tone && <path d={tone} className="icon-tone" />}
        {line && <path d={line} fill="none" stroke="currentColor" strokeWidth={1.5} strokeMiterlimit={10} />}
        {solid && <path d={solid} />}
      </svg>
    )
  }
