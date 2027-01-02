/** The word of the page for what the chat is about */
export type What = 'error' | 'issue' | 'request' | 'job'

const ABOUT_ONE_RUN = [
  'How does this work, step by step?',
  'Where does the time go?',
  'What could make it faster?',
]

const SUGGESTIONS: Record<What, string[]> = {
  error: [
    'Why does this happen?',
    'How do I fix it?',
    'What does the code do before it fails?',
    'How many requests does it affect?',
  ],
  issue: [
    'Why does this happen?',
    'How do I fix it?',
    'What does the code do here, step by step?',
    'How can I tell that a fix worked?',
  ],
  request: ABOUT_ONE_RUN,
  job: ABOUT_ONE_RUN,
}

/** Questions that the evidence can usually answer, for people who don't know what to ask */
export const suggestionsFor = (what: What, hasFailed: boolean) => [
  ...(hasFailed ? ['Why did it fail?', 'How do I fix it?'] : []),
  ...SUGGESTIONS[what],
]
