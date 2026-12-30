import { viewerRuntime } from './runtime'

const WEB_STORAGE_KEY = 'dicomvision-ui-preferences'

export async function loadUiPreferencesFromStorage(): Promise<unknown | null> {
  if (viewerRuntime.platform === 'desktop') {
    return window.viewerApi?.loadUiPreferences?.() ?? null
  }

  if (typeof window === 'undefined') {
    return null
  }

  const raw = window.localStorage.getItem(WEB_STORAGE_KEY)
  if (raw === null) return null
  const parsed: unknown = JSON.parse(raw)
  if (parsed === null) throw new Error('Invalid settings')
  return parsed
}

export async function saveUiPreferencesToStorage(payload: unknown): Promise<void> {
  if (viewerRuntime.platform === 'desktop') {
    await window.viewerApi?.saveUiPreferences?.(payload)
    return
  }

  if (typeof window === 'undefined') {
    return
  }

  window.localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(payload))
}
