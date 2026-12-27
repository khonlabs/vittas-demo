import { pixelBasedPreset, type TailwindConfig } from 'react-email'

/**
 * The look of the web app. An email can't use CSS variables, so these are the values of `apps/web/src/styles.css`, for both themes.
 * Only some email programs know `dark:`. The others show the light theme, or make a dark one of it by themselves.
 */
export const theme: TailwindConfig = {
  presets: [pixelBasedPreset],
  theme: {
    fontFamily: {
      // Nobody can count on a font being there, so this ends with the monospaced font of each system
      sans: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
    },
    colors: {
      background: '#fafafa',
      card: '#ffffff',
      muted: '#f3f5f7',
      border: '#e2e5e7',
      foreground: '#0f1419',
      body: '#3d4349',
      note: '#656b71',
      link: '#0b62b0',
      primary: '#0f1419',
      'primary-foreground': '#ffffff',
      critical: '#dc1d2a',
      'critical-ink': '#b3131f',
      'critical-soft': '#fdebec',
      good: '#1c6b30',
      'good-ink': '#1c6b30',
      'good-soft': '#e6f4e8',
      warn: '#c98a00',
      'warn-ink': '#7d5200',
      'warn-soft': '#fbf0d0',
      ok: '#2b59bd',
      axis: '#bbbec0',
      dark: {
        background: '#0c0e10',
        card: '#131619',
        muted: '#1c2024',
        border: '#2b3035',
        foreground: '#f3f5f6',
        body: '#c4c9ce',
        note: '#90969c',
        link: '#74b3f7',
        primary: '#eff3f4',
        'primary-foreground': '#0f1419',
        critical: '#f4212e',
        'critical-ink': '#ff6b74',
        'critical-soft': '#351216',
        good: '#7ccf7a',
        'good-ink': '#7ccf7a',
        'good-soft': '#13291a',
        warn: '#e8b931',
        'warn-ink': '#f0c550',
        'warn-soft': '#33290c',
        ok: '#3667c4',
        axis: '#505356',
      },
    },
  },
}

/** Titles and values, sentences, and notes */
export const FOREGROUND = 'text-foreground dark:text-dark-foreground'
export const BODY = 'text-body dark:text-dark-body'
export const NOTE = 'text-note dark:text-dark-note'
export const BORDER = 'border-solid border-border dark:border-dark-border'

export type Tone = 'critical' | 'warn' | 'good'

export const TONES: Record<Tone, { fill: string; badge: string }> = {
  critical: {
    fill: 'bg-critical dark:bg-dark-critical',
    badge: 'bg-critical-soft text-critical-ink dark:bg-dark-critical-soft dark:text-dark-critical-ink',
  },
  warn: {
    fill: 'bg-warn dark:bg-dark-warn',
    badge: 'bg-warn-soft text-warn-ink dark:bg-dark-warn-soft dark:text-dark-warn-ink',
  },
  good: {
    fill: 'bg-good dark:bg-dark-good',
    badge: 'bg-good-soft text-good-ink dark:bg-dark-good-soft dark:text-dark-good-ink',
  },
}
