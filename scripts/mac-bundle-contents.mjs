import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, join, sep } from 'node:path'

// Check the extracted payload, independent of container compression and timestamps.
// The outer .app directory differs between the disk image and the ZIP.
export function describeApp(app) {
  if (!lstatSync(app).isDirectory()) throw new Error('Missing app directory')
  const root = realpathSync(app)
  const files = new Map()
  const buffer = Buffer.allocUnsafe(256 * 1024)
  function visit(relative) {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const key = join(relative, entry.name)
      const path = join(root, key)
      if (entry.isDirectory()) {
        files.set(key, 'directory')
        visit(key)
      } else if (entry.isSymbolicLink()) {
        const target = readlinkSync(path)
        if (isAbsolute(target) || !realpathSync(path).startsWith(root + sep)) {
          throw new Error(`Non-portable link in app: ${key}`)
        }
        files.set(key, 'link:' + target)
      } else if (entry.isFile()) {
        const hash = createHash('sha256')
        const fd = openSync(path, 'r')
        try {
          for (;;) {
            const size = readSync(fd, buffer)
            if (!size) break
            hash.update(buffer.subarray(0, size))
          }
        } finally {
          closeSync(fd)
        }
        files.set(key, (lstatSync(path).mode & 0o111) + ':' + hash.digest('hex'))
      } else {
        throw new Error(`Unexpected app entry: ${key}`)
      }
    }
  }
  visit('')
  return files
}

export function compareApps(reference, candidate) {
  for (const key of new Set([...reference.keys(), ...candidate.keys()])) {
    if (reference.get(key) !== candidate.get(key)) throw new Error(`Bundle mismatch at ${key}`)
  }
}
