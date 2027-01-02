import type { ErrorDetail } from '@vittas/contracts'
import { messageParts } from '@vittas/core/message'
import { Fragment } from 'react'
import { Section } from '~/components/page'
import { int } from '~/lib/format'

/** What the grouping makes of the message */
function noteOf(learned: boolean, message: string | null, varies: boolean) {
  if (learned)
    return 'These messages come from the same line of code and differ only in a word or two, so those words are left out of the grouping.'
  if (message === null)
    return 'The message changes with the input, so only the type and the place it was thrown count.'
  return varies
    ? 'The highlighted parts can differ each time, so they are left out of the grouping.'
    : 'The message is the same every time.'
}

/** Explains why different messages are the same error, so people can check the grouping themselves. */
export function Grouping({ group, grouping, learned, rawMessages }: ErrorDetail) {
  const { type, message, place, route } = grouping
  const varies = rawMessages.length > 1 || messageParts(group.message).some((part) => part.kind)
  return (
    <Section
      title={
        group.count > 1 ? `Why these ${int(group.count)} are the same error` : 'How this error is grouped'
      }
      note={noteOf(learned, message, varies)}
    >
      {varies && (
        <ul className="mb-4 divide-y border-b">
          {rawMessages.map((text) => (
            <li key={text} className="px-3 py-2.5 text-xs break-words">
              {message === null ? text : <Message text={text} />}
            </li>
          ))}
        </ul>
      )}
      <dl className="grid gap-2 px-3 text-xs">
        <Key label="Service">{group.service}</Key>
        <Key label="Type">{type}</Key>
        {message !== null && !learned && <Key label="Message">{message}</Key>}
        {place.length > 0 && (
          <Key label="App code">
            {place.map((name) => (
              <span key={name} className="block">
                {name}
              </span>
            ))}
          </Key>
        )}
        {route && <Key label="Route">{route}</Key>}
      </dl>
    </Section>
  )
}

const Message = ({ text }: { text: string }) =>
  messageParts(text).map((part, i) =>
    part.kind ? (
      <mark key={i} className="bg-warn-soft px-0.5 text-warn-ink">
        {part.text}
      </mark>
    ) : (
      <Fragment key={i}>{part.text}</Fragment>
    ),
  )

const Key = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="grid gap-x-4 sm:grid-cols-[6rem_minmax(0,1fr)]">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="font-mono break-words">{children}</dd>
  </div>
)
