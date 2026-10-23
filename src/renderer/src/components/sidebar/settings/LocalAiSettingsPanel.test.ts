import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LocalAiSettingsPanel from './LocalAiSettingsPanel.vue'
import { setApiBaseURL } from '../../../services/apiBase'
import { setLocalAiSessionAccess } from '../../../services/localAi'

const runtime = vi.hoisted(() => ({ localAi: null as null | { getSessionAccess: ReturnType<typeof vi.fn>; configureEnvironment: ReturnType<typeof vi.fn> } }))
vi.mock('../../../platform/runtime', () => ({ viewerRuntime: runtime }))
const caps = { config_generation: 1, engine_version: '2.18.0', devices: ['mps'], organs: ['liver'], model_ready: true, reason: null }
afterEach(() => { setLocalAiSessionAccess(null); runtime.localAi = null; vi.unstubAllGlobals() })
describe('AI environment settings', () => {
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
  it('native configure uses argument-free bridge, reacquires access, then probes', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1')
    runtime.localAi = { configureEnvironment: vi.fn(async () => {}), getSessionAccess: vi.fn(async () => ({ backendOrigin: 'http://127.0.0.1:8600', capability: 'ab'.repeat(32) })) }
    const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify(caps))); vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(LocalAiSettingsPanel)
    expect(wrapper.find('input').exists()).toBe(false)
    await wrapper.get('[data-testid=ai-configure]').trigger('click'); await flushPromises()
    expect(runtime.localAi.configureEnvironment).toHaveBeenCalledWith()
    expect(runtime.localAi.getSessionAccess).toHaveBeenCalledWith()
    expect(fetcher.mock.calls.at(-1)?.[0]).toMatch(/\/probe$/); wrapper.unmount()
  })
  it('does not restore readiness after access is revoked during a probe', async () => {
    setApiBaseURL('http://127.0.0.1:8600/api/v1'); setLocalAiSessionAccess('ab'.repeat(32))
    vi.stubGlobal('fetch', async () => { setLocalAiSessionAccess(null); return new Response(JSON.stringify(caps)) })
    const wrapper = mount(LocalAiSettingsPanel); await wrapper.get('[data-testid=ai-probe]').trigger('click'); await flushPromises()
    expect(wrapper.text()).not.toContain('2.18.0'); wrapper.unmount()
  })
})
