import { messageParts } from '@vittas/core'

/*
 * Error messages, commit messages and logs are written by the app, its libraries and the people who use it.
 * They go to a provider outside and into a prompt, so what is private or only useful to an attacker is taken out first.
 */

const MAX_TEXT = 2_000

/** With a scheme, or a host with a path. A host alone stays, because it says which service did not answer. */
const ADDRESS =
  /\b(?:[a-z][a-z\d+.-]{0,20}:\/\/|www\.)[^\s"'`<>()\]]+|(?<![\w/.@-])(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s"'`<>()\]]*/gi

/** Codes such as HTTP 503 or SQLSTATE 40001 help find the cause. Phone and account numbers are longer. */
const MAX_CODE_DIGITS = 5
const isCode = (number: string) => number.replace(/\D/g, '').length <= MAX_CODE_DIGITS

/** People write phone and card numbers in groups, such as 081-234-5678, and each group alone looks like a code */
const GROUPS_OF_DIGITS = /(?<!\d)\d+(?:[ -]\d+)+/g

/** The text with user data, such as email addresses, and addresses on the internet replaced */
export const withoutValues = (text: string) =>
  messageParts(text.slice(0, MAX_TEXT).replace(ADDRESS, '<address>'))
    .map(({ kind, text }) => (kind === null || (kind === 'num' && isCode(text)) ? text : `<${kind}>`))
    .join('')
    .replace(GROUPS_OF_DIGITS, (groups) => (isCode(groups) ? groups : '<num>'))
