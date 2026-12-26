import type { ComponentProps, ReactNode } from 'react'
import { Button } from '~/components/ui/button'
import { useCopy } from '~/hooks/use-copy'
import { CheckIcon, CopyIcon } from '~/icons'

type CopyButtonProps = Omit<ComponentProps<typeof Button>, 'onClick'> & {
  text: string
  /** The text on the button. */
  label?: string
  children?: ReactNode
}

export function CopyButton({ text, label = 'Copy', children, ...props }: CopyButtonProps) {
  const { copied, copy } = useCopy()
  return (
    <Button variant="outline" onClick={() => copy(text)} {...props}>
      {copied ? <CheckIcon className="animate-in text-good-ink zoom-in-50" /> : <CopyIcon />}
      {children}
      <span aria-live="polite">{copied ? 'Copied' : label}</span>
    </Button>
  )
}
