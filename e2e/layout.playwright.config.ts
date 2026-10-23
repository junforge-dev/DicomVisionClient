import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testMatch: ['mobile-segmentation-layout.spec.ts', 'narrow-desktop-dock-layout.spec.ts'],
  outputDir: join(tmpdir(), 'dicomvision-layout-tests'),
  workers: 1,
  reporter: 'list',
  use: { channel: 'chrome', viewport: { width: 390, height: 844 } }
})
