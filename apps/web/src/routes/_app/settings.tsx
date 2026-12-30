import { createFileRoute, Outlet } from '@tanstack/react-router'
import { CreatedKeyProvider } from '~/features/connect/created-key'
import { SettingsLayout } from '~/features/settings/settings-layout'
import { useProject } from '~/lib/scope'

export const Route = createFileRoute('/_app/settings')({ component: ProjectSettings })

function ProjectSettings() {
  const project = useProject()
  return (
    <SettingsLayout of="project">
      {/* A new key belongs to one project */}
      <CreatedKeyProvider key={project.id}>
        <Outlet />
      </CreatedKeyProvider>
    </SettingsLayout>
  )
}
