import { readonly, shallowRef } from 'vue'

// Keep this opt-in separate from the UI preferences snapshot and session credentials.
const key = 'dicomvision.ct-ai.enabled.v1'
function read(): boolean {
  try { return typeof window !== 'undefined' && window.localStorage.getItem(key) === 'true' }
  catch { return false }
}
const enabled = shallowRef(read())
export const ctAiEnabled = readonly(enabled)

export function setCtAiEnabled(value: boolean): void {
  const next = value === true
  try {
    window.localStorage.setItem(key, String(next))
    enabled.value = next
  } catch {
    enabled.value = false
    try { window.localStorage.removeItem(key) } catch { /* Storage may be inaccessible. */ }
  }
}

if (typeof window !== 'undefined') {
  const sync = (event: StorageEvent) => {
    if (event.key !== key && event.key !== null) return
    try { if (event.storageArea && event.storageArea !== window.localStorage) return }
    catch { enabled.value = false; return }
    // Invalidate pending work even if a later opt-in has already reached storage.
    if (event.newValue !== 'true') enabled.value = false
    enabled.value = read()
  }
  window.addEventListener('storage', sync)
  import.meta.hot?.dispose(() => window.removeEventListener('storage', sync))
}
