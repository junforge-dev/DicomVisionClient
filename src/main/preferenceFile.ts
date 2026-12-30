import { randomUUID } from 'node:crypto'
import { open, readFile, rename, unlink } from 'node:fs/promises'

export async function readPreferenceFile(path: string): Promise<unknown | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (parsed === null) throw new Error('Invalid settings')
    return parsed
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    // Electron forwards IPC errors to the renderer. Parsing errors may include the input.
    throw new Error('Could not read settings')
  }
}

export async function writePreferenceFile(path: string, payload: unknown): Promise<void> {
  const json = JSON.stringify(payload, null, 2)
  const pending = `${path}.${randomUUID()}.tmp`
  const file = await open(pending, 'wx', 0o600)
  try {
    try {
      await file.writeFile(json, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(pending, path)
  } catch (error) {
    await unlink(pending).catch(() => {})
    throw error
  }
}
