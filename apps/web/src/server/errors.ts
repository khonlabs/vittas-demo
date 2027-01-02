import { MAX_UPTIME_CHECKS } from '@vittas/contracts'
import { minutes } from '@vittas/core'
import { HTTPError } from 'elysia'

/* Users see the text in `detail` as is, so it has to say what happened and what to do next */

export class NotFoundError extends HTTPError.id('not-found', 404) {
  readonly detail = "We can't find this. It may have been deleted, or the link may be mistyped."
}

export class UnsavableTextError extends HTTPError.id('unsavable-text', 422) {
  readonly detail =
    "Something you entered has an invisible character that can't be saved. Type it in instead of pasting it."
}

/** Pages try again by themselves after a 5xx, and then the database would do nothing else any more */
export class TooMuchToReadError extends HTTPError.id('too-much-to-read', 422) {
  readonly detail =
    'This is too much data to read at once. Choose a shorter period or one service, or try again later.'
}

export class OperatorOnlyError extends HTTPError.id('operator-only', 403) {
  readonly detail = 'Only the person who installed Vittas can use this.'
}

export class OwnerOnlyError extends HTTPError.id('owner-only', 403) {
  readonly detail = 'Only an organization owner can do this. Ask an owner to do it or to change your role.'
}

export class AdminOnlyError extends HTTPError.id('admin-only', 403) {
  readonly detail =
    'Only an owner or admin of this organization can do this. Ask one of them to do it or to change your role.'
}

export class ForeignOriginError extends HTTPError.id('foreign-origin', 403) {
  readonly detail =
    'This request came from another address, so it was blocked. If Vittas runs behind a reverse proxy, set PUBLIC_URL to the address you open.'
}

export class HttpsNeededError extends HTTPError.id('https-needed', 403) {
  readonly detail: string
  constructor(publicUrl: string) {
    super()
    this.detail = `Vittas only works over HTTPS here. Open ${new URL(publicUrl).origin} instead.`
  }
}

/** The worker saves new errors as issues every few seconds, so the web app can see an error first */
export class IssueNotSavedError extends HTTPError.id('issue-not-saved', 409) {
  readonly detail = 'This error is still being saved. Try again in a few seconds.'
}

export class AlreadySetUpError extends HTTPError.id('already-set-up', 409) {
  readonly detail = 'This system is already set up. Sign in to import the file.'
}

export class SignUpClosedError extends HTTPError.id('sign-up-closed', 403) {
  readonly detail = 'New accounts need an invite link here. Ask someone who already uses Vittas for one.'
}

export class CodeExpiredError extends HTTPError.id('code-expired', 410) {
  readonly detail = 'This code no longer works. Ask for a new one.'
}

export class WrongCodeError extends HTTPError.id('wrong-code', 422) {
  readonly detail = 'This is not the code we sent. Check the numbers in the email.'
}

/** Strangers see this one, so the reason is only in the log */
export class CodeNotSentError extends HTTPError.id('code-not-sent', 422) {
  readonly detail = "We couldn't send an email to this address. Check it, or try again later."
}

/** Rounded up, so the next try works when people or programs wait for as long as the answer says */
const waiting = (waitMs: number) => ({
  time: minutes(Math.ceil(waitMs / 60_000)),
  headers: { 'retry-after': String(Math.ceil(waitMs / 1000)) },
})

/** `waitMs` comes from the limit that refused it */
export class TooManyAttemptsError extends HTTPError.id('too-many-attempts', 429) {
  readonly detail: string
  readonly headers: Record<string, string>
  constructor(waitMs: number) {
    super()
    const { time, headers } = waiting(waitMs)
    this.detail = `Too many attempts. Try again in ${time}.`
    this.headers = headers
  }
}

/** `waitMs` comes from the limit that refused it */
export class TooManyTestsError extends HTTPError.id('too-many-tests', 429) {
  readonly detail: string
  readonly headers: Record<string, string>
  constructor(waitMs: number) {
    super()
    const { time, headers } = waiting(waitMs)
    this.detail = `You sent many tests. Look for the ones that were sent, or try again in ${time}.`
    this.headers = headers
  }
}

export class EmailTakenError extends HTTPError.id('email-taken', 409) {
  readonly detail = 'This email already has an account.'
}

export class SlugTakenError extends HTTPError.id('slug-taken', 409) {
  readonly detail = 'Another project already has this slug. Choose a different one.'
}

export class AlreadyMemberError extends HTTPError.id('already-member', 409) {
  readonly detail = 'The person with this email is already in the organization.'
}

export class AlreadyCheckedError extends HTTPError.id('already-checked', 409) {
  readonly detail = 'This project already checks that address.'
}

export class TooManyChecksError extends HTTPError.id('too-many-checks', 409) {
  readonly detail = `This organization already checks ${MAX_UPTIME_CHECKS} addresses, which is the most it can have. Stop checking one of them first.`
}

export class LastOwnerError extends HTTPError.id('last-owner', 409) {
  readonly detail = 'An organization needs at least one owner. Make someone else an owner first.'
}

export class OrganizationHasProjectsError extends HTTPError.id('organization-has-projects', 409) {
  readonly detail =
    'This organization still has projects. Move or delete all of them first, then delete the organization.'
}

/** An organization has one set of sample data at most, and creating a new one takes seconds */
export class SampleStaysError extends HTTPError.id('sample-stays', 409) {
  readonly detail =
    'Sample data stays in its organization. Delete it here, and create it again in the other organization.'
}

export class WrongAccountError extends HTTPError.id('wrong-account', 403) {
  readonly detail = 'This link invites another email. Sign in with the invited email first.'
}

export class WrongPasswordError extends HTTPError.id('wrong-password', 400) {
  readonly detail = 'Your current password is wrong.'
}

export class LinkExpiredError extends HTTPError.id('link-expired', 410) {
  readonly detail =
    'This link no longer works. It has expired, was already used or was turned off. Ask the sender for a new one.'
}

export class AssistantRequestExpiredError extends HTTPError.id('assistant-request-expired', 410) {
  readonly detail = 'This request has expired. Go back to your AI assistant and connect again.'
}

export class AiNotConnectedError extends HTTPError.id('ai-not-connected', 409) {
  readonly detail =
    'AI is not connected yet. An owner or admin of this organization can connect it in its settings.'
}

/** A real connection test failed, so the message depends on the cause */
export class AiConnectionError extends HTTPError.id('ai-connection', 422) {
  constructor(readonly detail: string) {
    super()
  }
}

/** A saved secret only works for the same service. Otherwise changing the address would leak it to a new place. */
export class EmailSecretRequiredError extends HTTPError.id('email-secret-required', 422) {
  constructor(readonly detail: string) {
    super()
  }
}

/** Uses 422 because some reverse proxies replace a 502 answer with their own page, hiding the cause from the user */
export class NotDeliveredError extends HTTPError.id('not-delivered', 422) {
  constructor(readonly detail: string) {
    super()
  }
}

export class ExportPasswordError extends HTTPError.id('export-password', 422) {
  readonly detail = 'This password does not open the file. Use the one that was chosen for the export.'
}

export class NotAnExportError extends HTTPError.id('not-an-export', 422) {
  readonly detail = 'This is not an export from Vittas. Its name ends with .tar.age.'
}

export class DamagedExportError extends HTTPError.id('damaged-export', 422) {
  readonly detail =
    'A part of this file is missing or was changed, so nothing was imported. Try another copy of it.'
}

export class NewerExportError extends HTTPError.id('newer-export', 422) {
  readonly detail =
    'This file was made by a newer version of Vittas. Update this installation, then import the file again.'
}

export class InstallationExportError extends HTTPError.id('installation-export', 422) {
  readonly detail =
    'This file has a whole installation with its accounts. Only the person who installed Vittas can import it, in the server settings.'
}

export class OrganizationExportError extends HTTPError.id('organization-export', 422) {
  readonly detail =
    'This file only has projects of one organization, and no accounts. Sign in, then import it in the settings of your organization.'
}

export class DiskFullError extends HTTPError.id('disk-full', 409) {
  readonly detail =
    'The disk of this server is almost full, so nothing was imported. The person who installed Vittas can make room.'
}

export class ExportRunningError extends HTTPError.id('export-running', 409) {
  readonly detail =
    'Your last export is still being downloaded. Wait until it is finished, or cancel it in your browser.'
}

export class SampleNotExportedError extends HTTPError.id('sample-not-exported', 409) {
  readonly detail = "Sample data can't be exported. Create it again wherever you need it."
}

export class ImportsBusyError extends HTTPError.id('imports-busy', 409) {
  readonly detail = 'Other people are importing right now. Try again in a few minutes.'
}

export class ImportRunningError extends HTTPError.id('import-running', 409) {
  readonly detail = 'Another import is being finished. Wait a minute and try again.'
}

/** The server restarted, or another import took its place */
export class ImportGoneError extends HTTPError.id('import-gone', 410) {
  readonly detail = 'This import was stopped before it finished, and nothing was changed. Start it again.'
}

export class DestinationTakenError extends HTTPError.id('destination-taken', 409) {
  readonly detail = 'This address is already one of your destinations.'
}

export class DestinationGoneError extends HTTPError.id('destination-gone', 409) {
  readonly detail = 'One of the destinations was deleted meanwhile. Reload the page and choose again.'
}

/** A rule without a destination would keep watching and tell nobody */
export class DestinationNeededError extends HTTPError.id('destination-needed', 409) {
  readonly detail: string
  constructor([first, ...others]: string[]) {
    super()
    const rest = others.length > 0 ? ` The same goes for ${others.length} more.` : ''
    this.detail = `${first} only sends here. Give it another destination first.${rest}`
  }
}
