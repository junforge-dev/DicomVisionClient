import { mount } from '@vue/test-utils'
import { expect, test, vi } from 'vitest'
import { initializePwaInstall, registerPwaServiceWorker } from '../../platform/pwaInstall'
import MobileWorkspaceApp from './MobileWorkspaceApp.vue'

vi.mock('vuetify/components', () => ({ VApp: { template: '<div><slot /></div>' }, VMain: { template: '<div><slot /></div>' } }))
vi.mock('../../composables/workspace/core/useViewerWorkspace', () => ({
  useViewerWorkspace: () => ({ workspaceEpoch: { value: 0 } })
}))
vi.mock('./MobileWorkspaceShell.vue', () => ({ default: { template: '<main />' } }))
vi.mock('../../composables/ui/useUiPreferences', () => ({ useUiPreferences: () => ({ themeId: 'dark' }) }))
vi.mock('../../platform/pwaInstall', () => ({
  registerPwaServiceWorker: vi.fn(async () => null),
  initializePwaInstall: vi.fn()
}))

test('direct mobile entry upgrades the worker without taking over the browser install prompt', () => {
  const app = mount(MobileWorkspaceApp)
  try {
    expect(registerPwaServiceWorker).toHaveBeenCalledTimes(1)
    expect(initializePwaInstall).not.toHaveBeenCalled()
  } finally {
    app.unmount()
  }
})
