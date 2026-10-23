import { describe, expect, it } from 'vitest'
import { UI_THEME_PRESETS } from '../constants/uiThemes'
import { vuetify } from './vuetify'

describe('workspace component themes', () => {
  it('uses the same default as the workspace preferences', () => {
    expect(vuetify.theme.name.value).toBe('industrial-utility')
  })

  it.each(UI_THEME_PRESETS)('registers the $id palette and color scheme', (preset) => {
    const theme = vuetify.theme.themes.value[preset.id]
    expect(theme.dark).toBe(preset.id !== 'clinical-light')
    expect(theme.colors).toMatchObject({
      background: preset.mobile.panel,
      surface: preset.mobile.panel,
      'surface-bright': preset.mobile.surface,
      'on-surface': preset.mobile.text,
      primary: preset.mobile.accent
    })
  })
})
