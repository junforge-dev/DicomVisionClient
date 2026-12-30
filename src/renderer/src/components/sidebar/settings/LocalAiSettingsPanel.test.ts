import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LocalAiSettingsPanel from './LocalAiSettingsPanel.vue'
import { invalidateApiSession, setApiBaseURL } from '../../../services/apiBase'
import { localAiApi, setLocalAiSessionAccess } from '../../../services/localAi'
import { setCtAiEnabled } from '../../../composables/ui/ctAiPreference'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import type { ManagedInstallProgress, ManagedTool } from '@shared/localAi'
import { BACKEND_RESTART, createBackendRestartGuard } from '../../../composables/workspace/core/backendRestart'

const runtime = vi.hoisted(() => ({ localAi: null as null | { getSessionAccess: ReturnType<typeof vi.fn>; configureEnvironment: ReturnType<typeof vi.fn>;
  installWithProgress?: ReturnType<typeof vi.fn>; installTotalSeg?: ReturnType<typeof vi.fn>; installRadiomics?: ReturnType<typeof vi.fn>; installNodules?: ReturnType<typeof vi.fn>; cancelManagedInstall?: ReturnType<typeof vi.fn> } }))
vi.mock('../../../platform/runtime', () => ({ viewerRuntime: runtime }))
const caps = { config_generation: 1, engine_version: '2.18.0', devices: ['mps'], organs: ['liver'], model_ready: true, reason: null }
const detector = { model: 'lung_nodule_ct_detection', bundle_version: '0.6.10', torch_version: '2.4.1+cpu', monai_version: '1.4.0', devices: ['cpu'] }
afterEach(() => { setCtAiEnabled(false); setLocalAiSessionAccess(null); runtime.localAi = null; vi.unstubAllGlobals() })

function progressFixture() {
  const installs: { tool: ManagedTool; emit(p:ManagedInstallProgress):void; finish(ok:boolean):void }[] = []
  const bridge = { configureEnvironment:vi.fn(), getSessionAccess:vi.fn(), cancelManagedInstall:vi.fn(),
    installWithProgress:vi.fn((tool:ManagedTool, emit:(p:ManagedInstallProgress)=>void) =>
      new Promise<boolean>(finish => installs.push({tool,emit,finish}))) }
  runtime.localAi = bridge
  return {bridge,installs}
}

describe('managed install progress', () => {
  it('prevents native restarts during an active task or draft, then allows an explicit choice', async () => {
    const { bridge } = progressFixture()
    setCtAiEnabled(true)
    const guard = createBackendRestartGuard(() => false)
    const pending = () => true
    guard.blockers.add(pending)
    const wrapper = mount(LocalAiSettingsPanel, { global: { provide: { [BACKEND_RESTART]: guard } } })
    try {
      const configure = wrapper.get('[data-testid="ai-configure"]')
      expect(wrapper.find('[data-testid="restart-blocked"]').exists()).toBe(true)
      for (const name of ['ai-configure', 'radiomics-install', 'nodules-install', 'totalseg-install']) {
        const button = wrapper.get('[data-testid="' + name + '"]')
        expect(button.attributes('disabled')).toBeDefined()
        await button.trigger('click')
      }
      expect(bridge.configureEnvironment).not.toHaveBeenCalled()
      expect(bridge.installWithProgress).not.toHaveBeenCalled()
      guard.blockers.delete(pending)
      await flushPromises()
      expect(configure.attributes('disabled')).toBeUndefined()
      await configure.trigger('click')
      expect(bridge.configureEnvironment).toHaveBeenCalledOnce()
    } finally { wrapper.unmount() }
  })
  it.each(['totalseg', 'radiomics', 'nodules'] as const)('replaces an earlier %s failure with the cancelled retry outcome', async tool => {
    const {bridge, installs} = progressFixture()
    const prefs = useUiPreferences(), previousLocale = prefs.locale.value
    setCtAiEnabled(true)
    prefs.setLocale('en-US')
    bridge.installWithProgress.mockRejectedValueOnce(new Error('/private/installer?token=secret'))
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      const install = () => wrapper.get(`[data-testid=${tool}-install]`).trigger('click')
      await install(); await flushPromises()
      expect(wrapper.text()).toMatch(/Check (?:disk|free space)/)
      expect(wrapper.text()).not.toMatch(/private|token=secret/)
      await install()
      installs[0].emit({stage:'download-mirror', received:512, total:1024})
      await flushPromises()
      expect(wrapper.get(`[data-testid=${tool}-progress]`).text()).toMatch(/mirror.*50%/)
      // Native cancellation can also come from declining the restart dialog, without a panel click.
      if (tool !== 'radiomics') await wrapper.get(`[data-testid=${tool}-cancel]`).trigger('click')
      installs[0].finish(false); await flushPromises()
      expect(wrapper.text()).toContain('Setup cancelled')
      expect(wrapper.text()).not.toMatch(/Check (?:disk|free space)|50%/)
      prefs.setLocale('zh-CN'); await flushPromises()
      expect(wrapper.text()).toContain('已取消设置')
      expect(wrapper.get(`[data-testid=${tool}-install]`).attributes('disabled')).toBeUndefined()
      expect(bridge.getSessionAccess).not.toHaveBeenCalled()
    } finally {wrapper.unmount(); prefs.setLocale(previousLocale)}
  })
  it.each(['totalseg','radiomics','nodules'] as const)('shows only current file bytes for %s; file completion is not install completion', async tool => {
    const {bridge,installs} = progressFixture()
    setCtAiEnabled(true)
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get(`[data-testid=${tool}-install]`).trigger('click')
      expect(installs.map(i => i.tool)).toEqual([tool])
      const {emit,finish} = installs[0]
      const progress = () => wrapper.get(`[data-testid=${tool}-progress]`)
      emit({stage:'python',received:1024}); await flushPromises()
      expect(progress().text()).toMatch(/当前文件|Current file/)
      expect(progress().text()).toContain('1 KiB')
      expect(progress().text()).not.toContain('%')
      emit({stage:'python',received:1024,total:4096}); await flushPromises()
      expect(progress().text()).toContain('25%')
      expect(progress().text()).toContain('4 KiB')
      emit({stage:'python',received:4096,total:4096}); await flushPromises()
      expect(progress().text()).toContain('100%')
      expect(bridge.getSessionAccess).not.toHaveBeenCalled()
      expect(wrapper.find(`[data-testid=${tool}-cancel]`).exists()).toBe(true)
      emit({stage:'verification'}); await flushPromises()
      expect(progress().text()).toMatch(/验证|校验|Verif/i)
      expect(progress().text()).not.toMatch(/KiB|%/)
      emit({stage:'/private/patient/file' as ManagedInstallProgress['stage']}); await flushPromises()
      expect(wrapper.text()).not.toContain('/private')
      if (tool === 'radiomics') {
        setCtAiEnabled(false); await flushPromises()
        expect(bridge.cancelManagedInstall).not.toHaveBeenCalled()
        emit({stage:'pyradiomics'}); await flushPromises()
        expect(progress().text()).toMatch(/PyRadiomics/)
      }
      await wrapper.get(`[data-testid=${tool}-cancel]`).trigger('click')
      expect(bridge.cancelManagedInstall).toHaveBeenCalledExactlyOnceWith(tool)
      emit({stage:'python',received:4096,total:4096}); finish(true); await flushPromises()
      expect(wrapper.find(`[data-testid=${tool}-progress]`).exists()).toBe(false)
      expect(bridge.getSessionAccess).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })

  it.each(['new port', 'same port'])('accepts an approved native restart without showing late data on %s', async mode => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1')
    const {bridge,installs} = progressFixture()
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get('[data-testid=radiomics-install]').trigger('click')
      const next = mode === 'new port' ? 'http://127.0.0.1:8601' : 'http://127.0.0.1:8600'
      if (mode === 'new port') setApiBaseURL(next + '/api/v1')
      else invalidateApiSession()
      installs[0].emit({stage:'python',received:100,total:100})
      await flushPromises()
      expect(wrapper.find('[data-testid=radiomics-progress]').exists()).toBe(false)
      expect(bridge.cancelManagedInstall).not.toHaveBeenCalled()
      bridge.getSessionAccess.mockResolvedValue({backendOrigin:next,capability:'ab'.repeat(32)})
      vi.stubGlobal('fetch',vi.fn(async () => Response.json({versions:{PyRadiomics:'3.1.0'},preset:'CT-native-25HU-v1'})))
      installs[0].finish(true); await flushPromises()
      expect(wrapper.get('[data-testid=radiomics-status]').text()).toContain('3.1.0')
    } finally { wrapper.unmount() }
  })

  it.each(['disconnect', 'disable'] as const)('ignores a native cancellation delivered after %s', async action => {
    const {installs} = progressFixture()
    setCtAiEnabled(true)
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get('[data-testid=nodules-install]').trigger('click')
      if (action === 'disconnect') setLocalAiSessionAccess(null)
      else { setCtAiEnabled(false); setCtAiEnabled(true) }
      installs[0].finish(false); await flushPromises()
      expect(wrapper.get('[data-testid=nodules-status]').text()).not.toMatch(/cancelled|已取消/i)
    } finally {wrapper.unmount()}
  })

  it.each(['disconnect','off','unmount'])('retires callbacks and ignores stale install success after %s', async end => {
    setCtAiEnabled(true)
    const {bridge,installs} = progressFixture()
    const wrapper = mount(LocalAiSettingsPanel)
    await wrapper.get('[data-testid=nodules-install]').trigger('click')
    const old = installs[0]
    if (end === 'disconnect') setLocalAiSessionAccess(null)
    else if (end === 'off') setCtAiEnabled(false)
    else wrapper.unmount()
    old.emit({stage:'model-nodules',received:99,total:100}); old.finish(true); await flushPromises()
    expect(bridge.cancelManagedInstall).toHaveBeenCalledExactlyOnceWith('nodules')
    expect(bridge.getSessionAccess).not.toHaveBeenCalled()
    if (end === 'unmount') return
    setCtAiEnabled(true); await flushPromises()
    await wrapper.get('[data-testid=nodules-install]').trigger('click')
    installs[1].emit({stage:'bootstrap'}); old.emit({stage:'model-nodules',received:99,total:100}); await flushPromises()
    expect(wrapper.get('[data-testid=nodules-progress]').text()).not.toContain('99%')
    installs[1].finish(false); await flushPromises(); wrapper.unmount()
  })
})
describe('AI environment settings', () => {
  it('defaults to opt-out without blocking connection or radiomics', async () => {
    runtime.localAi = { configureEnvironment: vi.fn(), getSessionAccess: vi.fn(), installTotalSeg: vi.fn(), installNodules: vi.fn() }
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      expect((wrapper.get('[data-testid=ct-ai-enabled]').element as HTMLInputElement).checked).toBe(false)
      for (const id of ['totalseg-install', 'ai-configure', 'ai-probe', 'nodules-install', 'nodules-probe'])
        expect(wrapper.get(`[data-testid=${id}]`).attributes('disabled')).toBeDefined()
      for (const id of ['ai-connect', 'radiomics-probe'])
        expect(wrapper.get(`[data-testid=${id}]`).attributes('disabled')).toBeUndefined()
    } finally { wrapper.unmount() }
  })
  it('still reports an invalid connection credential when CT AI is off', async () => {
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get('input[type=password]').setValue('invalid')
      await wrapper.get('form').trigger('submit'); await flushPromises()
      expect(wrapper.text()).toMatch(/Connect the local AI session|请连接本地 AI 会话/)
      expect((wrapper.get('input[type=password]').element as HTMLInputElement).value).toBe('')
    } finally { wrapper.unmount() }
  })
  it('connects with CT AI off and keeps a radiomics check and its authorization across toggles', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1')
    let finish!: (response: Response) => void
    const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get('input[type=password]').setValue('ab'.repeat(32))
      await wrapper.get('form').trigger('submit'); await flushPromises()
      expect((wrapper.get('input[type=password]').element as HTMLInputElement).value).toBe('')
      await wrapper.get('[data-testid=radiomics-probe]').trigger('click')
      setCtAiEnabled(true); setCtAiEnabled(false)
      finish(Response.json({ preset: 'CT-native-25HU-v1', versions: { PyRadiomics: '3.1.0' } }))
      await flushPromises()
      expect(wrapper.get('[data-testid=radiomics-status]').text()).toContain('3.1.0')
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/radiomics\/probe$/), expect.objectContaining({
        headers: expect.objectContaining({ 'X-DicomVision-AI-Capability': 'ab'.repeat(32) })
      }))
    } finally { wrapper.unmount() }
  })
  it.each(['ai-probe', 'nodules-probe'])('discards a late %s response after disabling and re-enabling', async id => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1'); setLocalAiSessionAccess('ab'.repeat(32))
    setCtAiEnabled(true)
    let finish!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve })))
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get(`[data-testid=${id}]`).trigger('click')
      setCtAiEnabled(false); setCtAiEnabled(true)
      finish(Response.json(id === 'ai-probe' ? caps : detector)); await flushPromises()
      expect(wrapper.text()).not.toMatch(/2\.18\.0|0\.6\.10/)
      expect(wrapper.get(`[data-testid=${id}]`).attributes('disabled')).toBeUndefined()
    } finally { wrapper.unmount() }
  })
  it.each([
    ['ai-configure', 'totalseg', 'disable'], ['ai-configure', 'totalseg', 'unmount'],
    ['totalseg-install', 'totalseg', 'unmount'], ['nodules-install', 'nodules', 'unmount']
  ])('cancels the native %s dialog via %s on %s and ignores its late reply', async (button, tool, end) => {
    setCtAiEnabled(true)
    let finish!: (result: boolean) => void
    const pending = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
    runtime.localAi = { configureEnvironment: pending, installNodules: pending, installTotalSeg: pending,
      getSessionAccess: vi.fn(), cancelManagedInstall: vi.fn().mockResolvedValue(undefined) }
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    await wrapper.get(`[data-testid=${button}]`).trigger('click')
    if (end === 'disable') setCtAiEnabled(false)
    wrapper.unmount()
    expect(runtime.localAi.cancelManagedInstall).toHaveBeenCalledExactlyOnceWith(tool)
    finish(true); await flushPromises()
    expect(runtime.localAi.getSessionAccess).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each(['totalseg', 'nodules'] as const)('cancels only the active %s installer on cross-window opt-out and ignores its late success', async tool => {
    let complete!: (ok: boolean) => void
    runtime.localAi = { configureEnvironment: vi.fn(), getSessionAccess: vi.fn(), cancelManagedInstall: vi.fn(),
      [tool === 'totalseg' ? 'installTotalSeg' : 'installNodules']: vi.fn(() => new Promise<boolean>(r => { complete = r })) }
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      const toggle = wrapper.get('[data-testid=ct-ai-enabled]')
      await toggle.setValue(true)
      await wrapper.get(`[data-testid=${tool}-install]`).trigger('click')
      localStorage.setItem('dicomvision.ct-ai.enabled.v1', 'false')
      window.dispatchEvent(new StorageEvent('storage', { key: 'dicomvision.ct-ai.enabled.v1', newValue: 'false', storageArea: localStorage }))
      await flushPromises()
      expect(runtime.localAi.cancelManagedInstall).toHaveBeenCalledExactlyOnceWith(tool)
      expect(wrapper.get('[data-testid=radiomics-probe]').attributes('disabled')).toBeUndefined()
      complete(true); await flushPromises()
      expect((toggle.element as HTMLInputElement).checked).toBe(false)
      expect(runtime.localAi.getSessionAccess).not.toHaveBeenCalled()
      expect(fetcher).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })
})
describe('AI environment settings with CT AI enabled', () => {
  beforeEach(() => setCtAiEnabled(true))
  it('uses password-only web session access, clears it after connect and probes explicitly', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1')
    const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify(caps))); vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    await wrapper.get('input[type=password]').setValue('ab'.repeat(32))
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect((wrapper.get('input[type=password]').element as HTMLInputElement).value).toBe('')
    expect(fetcher.mock.calls[0]?.[0]).toMatch(/\/capabilities$/)
    await wrapper.get('[data-testid=ai-probe]').trigger('click'); await flushPromises()
    expect(fetcher.mock.calls.at(-1)?.[0]).toMatch(/\/probe$/)
    expect(wrapper.text()).toContain('2.18.0'); expect(wrapper.text()).toContain('mps'); wrapper.unmount()
  })
  it('keeps the current session and review state when the native environment selection is cancelled', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1')
    setLocalAiSessionAccess('ab'.repeat(32))
    setCtAiEnabled(true)
    const authority = localAiApi.authority!.value
    const bridge = { configureEnvironment: vi.fn(async () => false), getSessionAccess: vi.fn() }
    runtime.localAi = bridge
    const fetcher = vi.fn(async () => Response.json(caps))
    vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get('[data-testid=ai-probe]').trigger('click')
      await flushPromises()
      expect(wrapper.text()).toContain('2.18.0')
      fetcher.mockClear()
      await wrapper.get('[data-testid=ai-configure]').trigger('click')
      await flushPromises()
      expect(bridge.configureEnvironment).toHaveBeenCalledOnce()
      expect.soft(localAiApi.authority!.value).toBe(authority)
      expect.soft(bridge.getSessionAccess).not.toHaveBeenCalled()
      expect.soft(fetcher).not.toHaveBeenCalled()
      expect(wrapper.text()).toContain('2.18.0')
    } finally { wrapper.unmount() }
  })
  it('native configure uses argument-free bridge, reacquires access, then probes', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1')
    runtime.localAi = { configureEnvironment: vi.fn(async () => {}), getSessionAccess: vi.fn(async () => ({ backendOrigin: 'http://127.0.0.1:8600', capability: 'ab'.repeat(32) })) }
    const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify(caps))); vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    expect(wrapper.find('input[type=password]').exists()).toBe(false)
    await wrapper.get('[data-testid=ai-configure]').trigger('click'); await flushPromises()
    expect(runtime.localAi.configureEnvironment).toHaveBeenCalledWith()
    expect(runtime.localAi.getSessionAccess).toHaveBeenCalledWith()
    expect(fetcher.mock.calls.at(-1)?.[0]).toMatch(/\/probe$/); wrapper.unmount()
  })
  it.each(['unchanged', 'renewed', 'unavailable'])('preserves review only for a reselected, identical native session (%s)', async mode => {
    const backendOrigin = 'http://127.0.0.1:8600'
    setApiBaseURL(backendOrigin + '/api/v1')
    setCtAiEnabled(true)
    setLocalAiSessionAccess('ab'.repeat(32))
    const authority = localAiApi.authority!.value
    const bridge = {
      configureEnvironment: vi.fn(async () => true),
      getSessionAccess: vi.fn(async () => {
        if (mode === 'unavailable') throw new Error('local_ai_unavailable')
        return { backendOrigin, capability: (mode === 'renewed' ? 'cd' : 'ab').repeat(32) }
      })
    }
    runtime.localAi = bridge
    const fetcher = vi.fn(async () => Response.json(caps))
    vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get('[data-testid=ai-configure]').trigger('click')
      await flushPromises()
      expect(bridge.getSessionAccess).toHaveBeenCalledOnce()
      if (mode === 'unchanged') expect(localAiApi.authority!.value).toBe(authority)
      else expect(localAiApi.authority!.value).not.toBe(authority)
      if (mode === 'unavailable') expect(fetcher).not.toHaveBeenCalled()
      else expect(fetcher).toHaveBeenCalledOnce()
    } finally { wrapper.unmount() }
  })
  it('does not restore readiness after access is revoked during a probe', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1'); setLocalAiSessionAccess('ab'.repeat(32))
    vi.stubGlobal('fetch', async () => { setLocalAiSessionAccess(null); return new Response(JSON.stringify(caps)) })
    const wrapper = mount(LocalAiSettingsPanel); await wrapper.get('[data-testid=ai-probe]').trigger('click'); await flushPromises()
    expect(wrapper.text()).not.toContain('2.18.0'); wrapper.unmount()
  })
  it('probes radiomics independently and clears its status on revocation', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1'); setLocalAiSessionAccess('ab'.repeat(32))
    const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify({
      preset:'CT-native-25HU-v1', versions:{PyRadiomics:'3.1.0'} })))
    vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    expect(wrapper.find('[data-testid=radiomics-configure]').exists()).toBe(false)
    await wrapper.get('[data-testid=radiomics-probe]').trigger('click'); await flushPromises()
    expect(fetcher.mock.calls.map(call => call[0])).toEqual(['http://127.0.0.1:8600/api/v1/ai/radiomics/probe'])
    expect(wrapper.get('[data-testid=radiomics-status]').text()).toContain('3.1.0')
    setLocalAiSessionAccess(null); await flushPromises()
    expect(wrapper.text()).not.toContain('3.1.0'); wrapper.unmount()
  })
  it('installs via the path-free bridge then verifies the detector in the refreshed session', async () => {
    const backendOrigin = 'http://127.0.0.1:8600'
    setApiBaseURL(backendOrigin + '/api/v1')
    const capability = 'ab'.repeat(32)
    runtime.localAi = { configureEnvironment: vi.fn(), getSessionAccess: vi.fn(async () => ({ backendOrigin, capability })),
      installNodules: vi.fn(async () => true) }
    const fetcher = vi.fn(async () => Response.json(detector)); vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      await wrapper.get('[data-testid=nodules-install]').trigger('click'); await flushPromises()
      expect(runtime.localAi.installNodules).toHaveBeenCalledWith()
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(backendOrigin + '/api/v1/ai/nodules/probe', expect.objectContaining({
        method: 'POST', redirect: 'error', credentials: 'omit', headers: expect.objectContaining({ 'X-DicomVision-AI-Capability': capability })
      }))
      const status = () => wrapper.get('[data-testid=nodules-status]').text()
      for (const part of ['0.6.10', '2.4.1+cpu', '1.4.0', 'cpu']) expect(status()).toContain(part)
      expect(wrapper.get('[data-testid=radiomics-status]').text()).toMatch(/Not checked|尚未检查/)
      setLocalAiSessionAccess(null); await flushPromises()
      expect(status()).not.toContain('0.6.10')
    } finally { wrapper.unmount() }
  })
  it('never accepts a late detector probe from a previous session', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1'); setLocalAiSessionAccess('ab'.repeat(32))
    let finish!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { finish = resolve })))
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      expect(wrapper.find('[data-testid=nodules-install]').exists()).toBe(false)
      await wrapper.get('[data-testid=nodules-probe]').trigger('click')
      setLocalAiSessionAccess('cd'.repeat(32)); finish(Response.json(detector)); await flushPromises()
      expect(wrapper.get('[data-testid=nodules-status]').text()).toMatch(/Not checked|尚未检查/)
    } finally { wrapper.unmount() }
  })
  it('clears earlier detector success on failed phantom verification and redacts install errors', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1'); setLocalAiSessionAccess('ab'.repeat(32))
    runtime.localAi = { configureEnvironment: vi.fn(), getSessionAccess: vi.fn(), installNodules: vi.fn().mockRejectedValue(new Error('/private/path')) }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(detector))
      .mockResolvedValueOnce(Response.json({ detail: 'nodule-self-test-failed' }, { status: 422 })))
    const wrapper = mount(LocalAiSettingsPanel)
    try {
      const status = () => wrapper.get('[data-testid=nodules-status]').text()
      await wrapper.get('[data-testid=nodules-probe]').trigger('click'); await flushPromises()
      expect(status()).toContain('0.6.10')
      await wrapper.get('[data-testid=nodules-probe]').trigger('click'); await flushPromises()
      expect(status()).toMatch(/phantom|体模/i); expect(status()).not.toContain('0.6.10')
      await wrapper.get('[data-testid=nodules-install]').trigger('click'); await flushPromises()
      expect(status()).toMatch(/install|安装/i); expect(status()).not.toContain('/private/path')
      expect(runtime.localAi.getSessionAccess).not.toHaveBeenCalled()
    } finally { wrapper.unmount() }
  })
  it.each(['totalseg', 'radiomics', 'nodules'] as const)('cancels %s without probing or reconnecting', async (tool) => {
    let finish!: (result: boolean) => void
    runtime.localAi = {configureEnvironment:vi.fn(), getSessionAccess:vi.fn(),
      [{totalseg:'installTotalSeg', radiomics:'installRadiomics', nodules:'installNodules'}[tool]]:vi.fn(() => new Promise<boolean>(resolve => {finish = resolve})),
      cancelManagedInstall:vi.fn(async () => finish(false))}
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    await wrapper.get(`[data-testid=${tool}-install]`).trigger('click')
    expect(wrapper.get('[data-testid=radiomics-probe]').attributes('disabled')).toBeDefined()
    await wrapper.get(`[data-testid=${tool}-cancel]`).trigger('click'); await flushPromises()
    expect(runtime.localAi.cancelManagedInstall).toHaveBeenCalledWith(...(tool === 'radiomics' ? [] : [tool]))
    expect(fetcher).not.toHaveBeenCalled()
    expect(runtime.localAi.getSessionAccess).not.toHaveBeenCalled()
    expect(wrapper.get(`[data-testid=${tool}-install]`).attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })
})
