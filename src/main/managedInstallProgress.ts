import { isManagedTool, LOCAL_AI_IPC, parseInstallProgress, type ManagedInstallProgress } from '../shared/localAi'

const prefix = Buffer.from('DICOMVISION_INSTALL ')
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function installProgressRequest(args: unknown[]) {
  const [tool, id] = args
  if (args.length !== 2 || !isManagedTool(tool) || typeof id !== 'string' || id.length !== 36 || !uuid.test(id))
    throw new Error('local_ai_unavailable')
  return {tool, id}
}

export function progressForFrame(frame: {send(channel: string, progress: ManagedInstallProgress): void},
  id: string, check: () => void, abort: () => void) {
  return (progress: ManagedInstallProgress) => {
    try {
      check()
      frame.send(`${LOCAL_AI_IPC.progress}:${id}`, progress)
    } catch { abort() }
  }
}

export function createInstallProgressReader(emit: (progress: ManagedInstallProgress) => void) {
  const line = Buffer.alloc(1024)
  let used = 0, discard = false, attempts = 0, resetAt = 0
  return (chunk: Buffer) => {
    const now = performance.now()
    if (now >= resetAt) { attempts = 0; resetAt = now + 1000 }
    for (let start = 0; start < chunk.length;) {
      // Drain excess diagnostics without parsing, queuing IPC or retaining a partial suffix.
      if (attempts >= 32) { used = 0; discard = chunk[chunk.length - 1] !== 10; return }
      const lf = chunk.indexOf(10, start), end = lf < 0 ? chunk.length : lf
      if (used + end - start > line.length) discard = true
      if (!discard) used += chunk.copy(line, used, start, end)
      if (lf < 0) return
      if (!discard && used > prefix.length && line.subarray(0, prefix.length).equals(prefix)) {
        attempts++
        let progress: ManagedInstallProgress | null = null
        try { progress = parseInstallProgress(JSON.parse(line.toString('utf8', prefix.length, used))) }
        catch { /* Unstructured diagnostics are never forwarded. */ }
        if (progress) emit(progress)
      }
      used = 0; discard = false; start = end + 1
    }
  }
}
