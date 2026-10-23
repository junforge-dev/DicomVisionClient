import { createVuetify } from 'vuetify'
import { UI_THEME_PRESETS } from '../constants/uiThemes'

export const vuetify = createVuetify({
  theme: {
    defaultTheme: 'industrial-utility',
    themes: Object.fromEntries(UI_THEME_PRESETS.map((theme) => {
      const dark = theme.id !== 'clinical-light'
      return [theme.id, {
        dark,
        colors: {
          background: theme.mobile.panel,
          surface: theme.mobile.panel,
          'surface-bright': theme.mobile.surface,
          'on-background': theme.mobile.text,
          'on-surface': theme.mobile.text,
          primary: theme.mobile.accent,
          secondary: dark ? '#f26a2f' : '#b85c25',
          info: theme.mobile.accent,
          success: dark ? '#34d399' : '#18794e',
          warning: dark ? '#fbbf24' : '#a65c00',
          error: dark ? '#fb7185' : '#ba2946'
        }
      }]
    }))
  }
})
