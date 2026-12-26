import { TextLink } from '~/components/page'
import { useCurrentUser } from '~/lib/session'

/** In place of the address field, while this installation can't send email. */
export function EmailMissing() {
  const { isAdmin } = useCurrentUser()
  return (
    <p className="bg-muted px-4 py-3 text-sm">
      Vitthas can't send email yet.{' '}
      {isAdmin ? (
        <TextLink to="/settings/email">Set up email</TextLink>
      ) : (
        'Ask your admin to set up email first.'
      )}
    </p>
  )
}
