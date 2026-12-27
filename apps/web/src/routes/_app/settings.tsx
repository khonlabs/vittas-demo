import { createFileRoute, Outlet } from '@tanstack/react-router'
import { CreatedKeyProvider } from '~/features/connect/created-key'
import { SettingsLayout } from '~/features/settings/settings-layout'
import { useScope } from '~/lib/scope'

export const Route = createFileRoute('/_app/settings')({ component: ProjectSettings })

function ProjectSettings() {
  const { project } = useScope()
  return (
    <SettingsLayout of="project">
      {/* A new key belongs to one project */}
      <CreatedKeyProvider key={project}>
        <Outlet />
      </CreatedKeyProvider>
    </SettingsLayout>
  )
}
