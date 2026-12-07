import { defineConfig } from '@playwright/test'
import frozen from './workspace-measured-stack.playwright.config'

// Run both independent PET cases with a static production bundle, not HMR.
export default defineConfig({
  ...frozen,
  testMatch: 'workspace-pet-roundtrip.spec.ts',
  projects: frozen.projects?.map(project => ({ ...project, name: 'pet-roundtrip-chrome' }))
})
