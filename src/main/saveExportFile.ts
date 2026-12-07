import type { BigIntStats } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { assertNotLocalAiSettingsExport } from './localAi'

export interface ExportFilePayload {
  data: Uint8Array | number[]
  directoryPath?: string | null
  fileName: string
}

export async function saveExportFile(directory: string, payload: ExportFilePayload, userDataPath: string) {
  const fileName = (payload.fileName || 'dicomvision-export').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'dicomvision-export'
  const extension = extname(fileName)
  const stem = extension ? fileName.slice(0, -extension.length) : fileName
  const bytes = Buffer.from(payload.data)
  await mkdir(directory, { recursive: true })

  for (let suffix = 0; ; suffix++) {
    const filePath = join(directory, suffix ? `${stem}-${suffix}${extension}` : fileName)
    assertNotLocalAiSettingsExport(filePath, userDataPath)
    let handle
    try {
      handle = await open(filePath, 'wx')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST' || code === 'EISDIR') continue
      // Windows may report access denied for an occupied directory.
      if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES') &&
          await lstat(filePath).then(entry => entry.isDirectory(), () => false)) continue
      throw error
    }

    let owned: BigIntStats | undefined
    try {
      try {
        owned = await handle.stat({ bigint: true })
        await handle.writeFile(bytes)
      } finally {
        await handle.close()
      }
    } catch (error) {
      // A user may have moved the partial export and reused its name.
      if (owned) {
        try {
          const entry = await lstat(filePath, { bigint: true })
          if (entry.dev === owned.dev && entry.ino === owned.ino) await unlink(filePath)
        } catch (cleanupError) {
          if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new AggregateError([error, cleanupError], 'Export failed and its partial file could not be removed.', { cause: error })
          }
        }
      }
      throw error
    }
    return { directoryPath: dirname(filePath), filePath }
  }
}
