// Build-time copies for Nginx. Keep the original files for identity requests.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const root = 'dist-web/assets'
for (const entry of readdirSync(root, { withFileTypes: true })) {
  if (!entry.isFile() || !/\.(js|css|wasm|svg)$/.test(entry.name)) continue
  const path = join(root, entry.name)
  const bytes = readFileSync(path)
  if (bytes.length < 1024) continue
  const compressed = gzipSync(bytes, { level: 9 })
  if (compressed.length < bytes.length) writeFileSync(path + '.gz', compressed)
}
