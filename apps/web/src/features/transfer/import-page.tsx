import { BackLink, PageHeader } from '~/components/page'
import { Button } from '~/components/ui/button'
import { useSignedIn } from '~/features/account/use-signed-in'
import { ImportSteps, lostSettingsNote } from './import-steps'

/** For someone who comes back to a new installation, before there is any account. */
export function ImportPage() {
  const goTo = useSignedIn()
  return (
    <div className="mx-auto w-full max-w-md">
      <PageHeader
        back={<BackLink to="/signup">Start without a file</BackLink>}
        title="Import an export"
        note="Brings back everything from the file, so you can go on where you stopped."
      />
      <ImportSteps accountsNote="Everyone signs in with the email and password they had.">
        {(done) => (
          <div role="status" className="space-y-5">
            <p>
              <strong className="font-semibold">Everything is back.</strong> Sign in with the email and
              password you had. {lostSettingsNote(done)}
            </p>
            <Button size="lg" className="h-10 w-full text-sm" onClick={() => void goTo('/login')}>
              Sign in
            </Button>
          </div>
        )}
      </ImportSteps>
    </div>
  )
}
