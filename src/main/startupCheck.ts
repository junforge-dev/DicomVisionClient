import { DESKTOP_STARTUP_TIMEOUT_MS } from '../shared/appConfig'

// A successful exit alone can also mean the process handed off to another
// instance. Wait for the mounted reader to acknowledge its own live backend.
export function checkPackagedReader(check: {
  failed(): boolean
  renderer(): Promise<string | undefined>
  owned(): string | null
  finish(ok: boolean): void
}) {
  let finished = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const finish = (ok: boolean) => {
    if (finished) return
    finished = true
    clearTimeout(timeout)
    clearTimeout(retry)
    check.finish(ok)
  }
  const timeout = setTimeout(() => finish(false), DESKTOP_STARTUP_TIMEOUT_MS + 5_000)
  async function probe() {
    if (check.failed()) return finish(false)
    const origin = check.owned()
    if (origin) {
      const value = await check.renderer()
      if (finished) return
      if (value) return finish(value === origin && check.owned() === origin)
    }
    retry = setTimeout(run, 150)
  }
  function run() {
    void probe().catch(() => finish(false))
  }
  run()
}
