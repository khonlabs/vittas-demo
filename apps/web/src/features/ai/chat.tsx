import { Dialog } from '@base-ui/react/dialog'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Chat as ChatData, ChatQuestion, ChatSubject } from '@vittas/contracts'
import { MAX_QUESTION_LENGTH } from '@vittas/contracts'
import { type KeyboardEvent, type RefObject, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { Ago } from '~/components/ago'
import { ConfirmButton } from '~/components/confirm-button'
import { Notice } from '~/components/notice'
import { TextLink } from '~/components/page'
import { SectionError } from '~/components/states'
import { Button } from '~/components/ui/button'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '~/components/ui/input-group'
import { AgainIcon, CloseIcon, DeleteIcon, SendIcon } from '~/icons'
import { AI_PROVIDERS } from '~/lib/ai-providers'
import { api } from '~/lib/api'
import { queries } from '~/lib/queries'
import { useCanEdit, useScope } from '~/lib/scope'
import { ChatAnswer } from './chat-answer'
import { ReadingEvidence } from './reading-evidence'
import { suggestionsFor, type What } from './suggestions'

type Ai = NonNullable<ChatData['ai']>

export type ChatProps = {
  subject: ChatSubject
  what: What
  hasFailed: boolean
  /** What someone has typed so far. It outlives the pane, which is easy to close by accident. */
  draft: string
  onDraft: (draft: string) => void
  field: RefObject<HTMLTextAreaElement | null>
  onClose: () => void
}

/** Everything that the team asked the AI about one issue or request, and a field for the next question. */
export function Chat({ subject, what, hasFailed, draft, onDraft, field, onClose }: ChatProps) {
  const { project } = useScope()
  const canEdit = useCanEdit()
  const client = useQueryClient()
  const chat = queries.chat(project, subject)
  const query = useQuery(chat)
  const ask = useMutation({
    mutationFn: (question: string) => api.ask(project, subject, question),
    meta: { refresh: false },
    onSuccess: (data, question) => {
      client.setQueryData(chat.queryKey, data)
      // A suggestion leaves alone what someone is typing
      if (question === draft) onDraft('')
    },
    onError: (error) => toast.error(error.message),
  })
  const clear = useMutation({
    mutationFn: () => api.clearChat(project, subject),
    onSuccess: () => toast.success('Chat deleted'),
    onError: (error) => toast.error(error.message),
  })
  const send = (question: string) => {
    if (question.trim() && !ask.isPending) ask.mutate(question)
  }
  const { ai = null, questions = [] } = query.data ?? {}

  return (
    <>
      <header className="flex h-13 shrink-0 items-center gap-1 border-b pr-3 pl-5">
        <Dialog.Title className="min-w-0 flex-1 truncate text-sm font-semibold">
          {canEdit ? `Ask AI about this ${what}` : `What AI said about this ${what}`}
        </Dialog.Title>
        {canEdit && questions.length > 0 && (
          <ConfirmButton
            variant="ghost"
            size="icon-sm"
            aria-label="Delete this chat"
            title="Delete this chat?"
            description="Its questions and answers are deleted for everyone in the organization."
            action="Delete chat"
            onConfirm={() => clear.mutate()}
          >
            <DeleteIcon />
          </ConfirmButton>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </Button>
      </header>
      {query.isLoadingError ? (
        <div className="flex-1 p-5">
          <SectionError query={query} />
        </div>
      ) : questions.length > 0 ? (
        <Questions
          questions={questions}
          now={query.dataUpdatedAt}
          onRetry={ai && canEdit ? send : undefined}
          isAsking={ask.isPending}
        />
      ) : (
        <div className="flex-1 overflow-y-auto p-5">
          {ai ? (
            <Offer
              ai={ai}
              what={what}
              suggestions={suggestionsFor(what, hasFailed)}
              isAsking={ask.isPending}
              onAsk={send}
            />
          ) : (
            query.data && <NotConnected what={what} />
          )}
        </div>
      )}
      {canEdit && (ai || questions.length > 0) && (
        <footer className="shrink-0 border-t p-4 pb-[calc(--spacing(4)+var(--drawer-keyboard-inset,0px))]">
          {ai ? (
            <>
              <Composer
                field={field}
                what={what}
                draft={draft}
                onDraft={onDraft}
                isAsking={ask.isPending}
                onSend={() => send(draft)}
              />
              <p className="mt-2 text-xs text-pretty text-muted-foreground">
                {ai.model} knows only the evidence of this {what}. Its answers are checked against that, but
                can still be wrong.
              </p>
            </>
          ) : (
            <NotConnected what={what} />
          )}
        </footer>
      )}
    </>
  )
}

const NotConnected = ({ what }: { what: What }) => (
  <p className="text-pretty text-muted-foreground">
    An AI model of your choice can answer questions about this {what}.{' '}
    <TextLink to="/organization/ai">Connect AI</TextLink>
  </p>
)

type OfferProps = {
  ai: Ai
  what: What
  suggestions: string[]
  isAsking: boolean
  onAsk: (question: string) => void
}

/** What can be asked, and what then leaves the system */
const Offer = ({ ai: { provider, model }, what, suggestions, isAsking, onAsk }: OfferProps) => (
  <>
    <p className="text-pretty">
      Ask anything about this {what} and the code behind it. Every answer says what is from the evidence and
      what is general knowledge, and everyone in the organization can read it.
    </p>
    <ul aria-label="Suggested questions" className="mt-5 space-y-2">
      {suggestions.map((question) => (
        <li key={question}>
          <Button
            variant="outline"
            className="h-auto min-h-9 w-full justify-start py-2 text-left whitespace-normal"
            focusableWhenDisabled
            disabled={isAsking}
            onClick={() => onAsk(question)}
          >
            {question}
          </Button>
        </li>
      ))}
    </ul>
    <p className="mt-5 text-xs text-pretty text-muted-foreground">
      Each question sends the evidence of this {what}, which includes the steps and the last logs of a
      request, to {AI_PROVIDERS[provider].recipient} ({model}). Values in queries, and emails, addresses and
      long numbers in messages, are removed first. What you type is sent as it is.
    </p>
  </>
)

type QuestionsProps = {
  questions: ChatQuestion[]
  now: number
  /** Missing for people who can't ask. */
  onRetry?: (question: string) => void
  isAsking: boolean
}

function Questions({ questions, now, onRetry, isAsking }: QuestionsProps) {
  const list = useRef<HTMLOListElement>(null)
  const latest = questions.at(-1)
  // A new answer is read from its question on, however long it is
  useEffect(() => {
    const question = list.current?.lastElementChild
    question?.scrollIntoView({ block: 'start' })
  }, [latest?.id, latest?.status])
  return (
    <div className="flex-1 overflow-y-auto overscroll-contain p-5">
      <ol ref={list} aria-live="polite" aria-label="Questions and answers" className="space-y-8">
        {questions.map(({ id, text, askedBy, createdAt, status, model, error, answer, evidence }) => (
          <li key={id} className="scroll-mt-5">
            <div className="mb-3 bg-muted px-4 py-3">
              <p className="text-xs text-muted-foreground">
                {askedBy ?? 'Someone who left'}, <Ago ts={createdAt} />
              </p>
              <p className="whitespace-pre-wrap text-foreground">{text}</p>
            </div>
            {status === 'pending' && <ReadingEvidence model={model} since={createdAt} now={now} />}
            {status === 'failed' && (
              <Notice>
                <p>There is no answer. {error}</p>
                {onRetry && (
                  <Button
                    variant="outline"
                    focusableWhenDisabled
                    disabled={isAsking}
                    onClick={() => onRetry(text)}
                  >
                    <AgainIcon /> Try again
                  </Button>
                )}
              </Notice>
            )}
            {answer && <ChatAnswer answer={answer} evidence={evidence} />}
          </li>
        ))}
      </ol>
    </div>
  )
}

type ComposerProps = Pick<ChatProps, 'field' | 'what' | 'draft' | 'onDraft'> & {
  isAsking: boolean
  onSend: () => void
}

function Composer({ field, what, draft, onDraft, isAsking, onSend }: ComposerProps) {
  const onKeyDown = (event: KeyboardEvent) => {
    // Enter also confirms a word in an input method, such as one for Japanese
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    onSend()
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSend()
      }}
    >
      <InputGroup>
        <InputGroupTextarea
          ref={field}
          aria-label="Question"
          placeholder={`Ask about this ${what}`}
          maxLength={MAX_QUESTION_LENGTH}
          className="max-h-40 min-h-9"
          value={draft}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <InputGroupAddon align="inline-end" className="self-end">
          <InputGroupButton
            type="submit"
            size="icon-sm"
            aria-label="Ask"
            focusableWhenDisabled
            disabled={isAsking || !draft.trim()}
          >
            <SendIcon />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </form>
  )
}
