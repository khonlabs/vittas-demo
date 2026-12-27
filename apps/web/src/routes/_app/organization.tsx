import { createFileRoute, Outlet } from '@tanstack/react-router'
import { SettingsLayout } from '~/features/settings/settings-layout'

export const Route = createFileRoute('/_app/organization')({
  staticData: { area: 'organization' },
  component: () => (
    <SettingsLayout of="organization">
      <Outlet />
    </SettingsLayout>
  ),
})
