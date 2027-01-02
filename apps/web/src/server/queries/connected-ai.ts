import { AiSetting } from '@vittas/contracts'
import type { Context } from '../context'

/** The AI that an organization's next question goes to. Null while it has not connected one. */
export async function connectedAi({ settings }: Pick<Context, 'settings'>, organizationId: string) {
  const connection = await settings.of(organizationId).read(AiSetting)
  return connection && { provider: connection.provider, model: connection.model }
}
