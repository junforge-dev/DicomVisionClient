import { ref, shallowRef } from 'vue'

type State = 'idle' | 'loading' | 'failed' | 'exhausted' | 'loaded'
const styles = () => Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))

export function createWorkspacePaneLoader<T>(importPane: () => Promise<{ default: T }>, prepare?: () => Promise<void | ((error: unknown) => boolean)>) {
  const component = shallowRef<T | null>(null)
  const state = ref<State>('idle')
  const owned = new Set<HTMLLinkElement>()
  const failed = new WeakSet<HTMLLinkElement>()
  const needsRepair = (link: HTMLLinkElement) => failed.has(link) || !link.sheet
  let attempts = 0

  function repair(link: HTMLLinkElement) {
    if (!link.isConnected) return Promise.reject(new Error('Viewer stylesheet removed'))
    const replacement = link.cloneNode(false) as HTMLLinkElement
    owned.delete(link)
    owned.add(replacement)
    return new Promise<void>((resolve, reject) => {
      replacement.onload = () => replacement.sheet ? resolve() : reject(new Error('Stylesheet not attached'))
      replacement.onerror = () => {
        failed.add(replacement)
        reject(new Error('Stylesheet unavailable'))
      }
      link.replaceWith(replacement)
    })
  }

  async function load() {
    if (state.value !== 'idle' && state.value !== 'failed') return
    state.value = 'loading'
    attempts++
    try {
      // Vite remembers even failed preload URLs. Reattach missing styles at
      // their original cascade positions before allowing a cached import.
      const missing = [...owned].filter(needsRepair)
      if (missing.length) {
        const results = await Promise.allSettled(missing.map(repair))
        if (results.some(result => result.status === 'rejected')) throw new Error('Viewer styles unavailable')
      }
      const canReimport = prepare ? await prepare() : undefined
      // Vite appends the dependencies of this import synchronously. Don't
      // retry unrelated links that another async pane owns.
      const before = new Set(styles())
      const pending = importPane()
      for (const link of styles()) {
        if (before.has(link)) continue
        owned.add(link)
        link.addEventListener('error', () => failed.add(link), { once: true })
      }
      const module = await pending.catch(error => {
        if (!canReimport?.(error)) throw error
        return importPane()
      })
      if ([...owned].some(needsRepair)) throw new Error('Viewer styles unavailable')
      component.value = module.default
      state.value = 'loaded'
    } catch {
      state.value = attempts >= 3 ? 'exhausted' : 'failed'
    }
  }
  // A new, explicit dialog action has its own allowance. Keep any running
  // download, and never reset the limit merely because a view re-rendered.
  function openDialog() {
    if (state.value === 'exhausted' || state.value === 'failed') {
      attempts = 0
      state.value = 'idle'
    }
    return load()
  }

  return { component, state, load, openDialog }
}
