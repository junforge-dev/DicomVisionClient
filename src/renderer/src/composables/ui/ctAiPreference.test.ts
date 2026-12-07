import { isReadonly, watch } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'

const key = 'dicomvision.ct-ai.enabled.v1'
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); vi.resetModules() })

it('does not adopt or overwrite another tool\'s unprefixed opt-in', async () => {
  localStorage.setItem('services.aiEnabled', 'true')
  const { ctAiEnabled, setCtAiEnabled } = await import('./ctAiPreference')
  expect(ctAiEnabled.value).toBe(false)
  expect(localStorage.getItem(key)).toBeNull()
  setCtAiEnabled(true); setCtAiEnabled(false)
  expect(localStorage.getItem('services.aiEnabled')).toBe('true')
})

it('defaults off and persists only the explicit boolean across reloads', async () => {
  const pref = await import('./ctAiPreference')
  expect(isReadonly(pref.ctAiEnabled)).toBe(true)
  expect(pref.ctAiEnabled.value).toBe(false)
  pref.setCtAiEnabled(true)
  expect(localStorage.getItem(key)).toBe('true')
  expect(localStorage.length).toBe(1)
  vi.resetModules()
  const reopened = await import('./ctAiPreference')
  expect(reopened.ctAiEnabled.value).toBe(true)
  reopened.setCtAiEnabled(false)
  expect(localStorage.getItem(key)).toBe('false')
})

it('synchronizes another window, including clear and invalid data, without replaying obsolete events', async () => {
  const { ctAiEnabled } = await import('./ctAiPreference')
  const notify = (changedKey: string | null, newValue: string | null) =>
    window.dispatchEvent(new StorageEvent('storage', { key: changedKey, newValue, storageArea: localStorage }))
  localStorage.setItem(key, 'true'); notify(key, 'true')
  expect(ctAiEnabled.value).toBe(true)
  localStorage.clear(); notify(null, null)
  expect(ctAiEnabled.value).toBe(false)
  notify(key, 'true')
  expect(ctAiEnabled.value).toBe(false)
  localStorage.setItem(key, '"true"'); notify(key, '"true"')
  expect(ctAiEnabled.value).toBe(false)
})

it('delivers opt-out even when another window has already re-enabled before event delivery', async () => {
  const { ctAiEnabled, setCtAiEnabled } = await import('./ctAiPreference')
  setCtAiEnabled(true)
  const changes: boolean[] = []
  const stop = watch(ctAiEnabled, value => changes.push(value), { flush: 'sync' })
  try {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'false', storageArea: localStorage }))
    expect(changes).toEqual([false, true])
  } finally { stop() }
})

it('removes a previous opt-in if persisting opt-out fails', async () => {
  const { ctAiEnabled, setCtAiEnabled } = await import('./ctAiPreference')
  setCtAiEnabled(true)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  setCtAiEnabled(false)
  expect(ctAiEnabled.value).toBe(false)
  expect(localStorage.getItem(key)).toBeNull()
})
