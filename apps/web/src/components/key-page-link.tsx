import { ExternalLink } from 'lucide-react'

/** The hint of a field for a key, leading to the page of the provider where people create one. */
export function KeyPageLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1">
      {children} <ExternalLink className="size-3.5" aria-hidden />
    </a>
  )
}
