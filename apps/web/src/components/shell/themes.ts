import { DarkIcon, type Icon, LightIcon, SystemIcon } from '~/icons'
import type { Theme } from '~/stores/ui'

export const THEMES: { value: Theme; label: string; Icon: Icon }[] = [
  { value: 'dark', label: 'Dark', Icon: DarkIcon },
  { value: 'light', label: 'Light', Icon: LightIcon },
  { value: 'system', label: 'System', Icon: SystemIcon },
]
