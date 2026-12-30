import type { ChildProcess } from 'node:child_process'
import { DESKTOP_DEV_BACKEND_ORIGIN } from '../shared/appConfig'

const POLL_MS = 400
const PROBE_TIMEOUT_MS = 2_000

// A development server can be running next to the installed app. Reuse
// a server outside the packaged app only when its address was supplied.
export function externalOrigin(packaged: boolean, configured?: string): string | undefined {
  return configured?.trim() || (packaged ? undefined : DESKTOP_DEV_BACKEND_ORIGIN)
}

export async function isBackendReady(origin: string, budgetMs = PROBE_TIMEOUT_MS, cancelled?: AbortSignal): Promise<boolean> {
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), Math.min(PROBE_TIMEOUT_MS, budgetMs))
  const signal = cancelled ? AbortSignal.any([timeout.signal, cancelled]) : timeout.signal
  try {
    const response = await fetch(`${origin}/health`, { signal, redirect: 'error' })
    if (!response.ok) {
      await response.body?.cancel()
      return false
    }
    const body = await response.json() as { status?: unknown } | null
    return !signal.aborted && body?.status === 'ok'
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

// DLL and dylib validation can dominate first launch. Keep the live
// process, share one deadline across attempts, and retry only on exit.
export async function waitForOwnedBackend(
  origin: string,
  child: ChildProcess,
  deadline: number
): Promise<boolean> {
  const lifetime = new AbortController()
  const cancel = () => lifetime.abort()
  const { signal } = lifetime
  child.once('exit', cancel)
  child.once('error', cancel)
  try {
    while (!signal.aborted && child.exitCode == null && child.signalCode == null) {
      const budget = deadline - performance.now()
      if (budget <= 0) return false
      if (await isBackendReady(origin, budget, signal)) {
        return !signal.aborted && performance.now() < deadline
      }
      if (signal.aborted || performance.now() >= deadline) return false
      await new Promise<void>(resolve => {
        const done = () => {
          signal.removeEventListener('abort', done)
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(done, Math.min(POLL_MS, deadline - performance.now()))
        signal.addEventListener('abort', done, { once: true })
      })
    }
    return false
  } finally {
    child.removeListener('exit', cancel)
    child.removeListener('error', cancel)
  }
}
