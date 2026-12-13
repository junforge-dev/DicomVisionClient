import { readFileSync } from 'node:fs'

const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
export const releaseVersion: string = manifest.version
export const numericSliceMode = process.env.VITE_CLIENT_SLICE_RENDERING ?? (manifest.release?.numericSlices ? '1' : '0')
