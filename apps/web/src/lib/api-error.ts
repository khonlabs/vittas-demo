/** The message comes from the `detail` that the API writes for users, so it can be shown as is */
export class ApiError extends Error {
  readonly name = 'ApiError'
  constructor(
    /** HTTP status, or 0 when the server cannot be reached */
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

const hasStatus = (error: unknown, status: number): error is ApiError =>
  error instanceof ApiError && error.status === status

/** The session expired or was revoked */
export const isSignedOut = (error: unknown) => hasStatus(error, 401)

/** The data just arrived and the worker has not saved it yet. Retrying in a few seconds works. */
export const isStillSaving = (error: unknown) => hasStatus(error, 409)

/** A link that expired, was already used or was turned off */
export const isExpired = (error: unknown) => hasStatus(error, 410)

/** A part that this person's role may not open */
export const isForbidden = (error: unknown): error is ApiError => hasStatus(error, 403)

/** A reverse proxy refuses requests of this size */
export const isTooLarge = (error: unknown) => hasStatus(error, 413)

/** Retrying can only help when the problem is temporary */
export const isTemporary = (error: unknown) =>
  !(error instanceof ApiError) || error.status === 0 || error.status >= 500
