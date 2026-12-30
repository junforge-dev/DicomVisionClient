import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const token = 'a1'.repeat(32)
const origin = 'http://127.0.0.1:8100'
const ready = { config_generation: 7, engine_version: '2.18.0', devices: ['cpu'], organs: ['liver'], model_ready: true, reason: null }

async function setup(optIn = true) {
  const preference = await import('../composables/ui/ctAiPreference')
  if (optIn) preference.setCtAiEnabled(true)
  const base = await import('./apiBase')
  base.setApiBaseURL(origin + '/api/v1')
  const ai = await import('./localAi')
  return { base, ai, preference }
}

describe('local AI HTTP credential isolation', () => {
  beforeEach(() => { vi.resetModules(); localStorage.clear(); sessionStorage.clear() })
  afterEach(() => { vi.unstubAllGlobals() })

  it('sends no new inference or model probes while CT AI is off, even with valid credentials', async () => {
    const { ai, preference } = await setup(false)
    ai.setLocalAiSessionAccess(token)
    const fetcher = vi.fn(async (_url: string) => Response.json({}))
    vi.stubGlobal('fetch', fetcher)
    expect(preference.ctAiEnabled.value).toBe(false)
    for (const call of [() => ai.probeLocalAi(), () => ai.probeNodules(),
      () => ai.localAiApi.start({} as never), () => ai.organMaskApi.nodules({} as never)]) {
      await expect(call()).rejects.toThrow('ct-ai-disabled')
    }
    expect(fetcher).not.toHaveBeenCalled()
    await ai.localAiApi.cancel('job')
    await ai.probeRadiomics()
    await ai.organMaskApi.candidateMask({} as never)
    expect(fetcher.mock.calls).toHaveLength(3)
  })

  it.each(['detector','probe','totalProbe'] as const)('aborts %s and rejects late results across disable and re-enable', async kind => {
    const { ai, preference } = await setup()
    ai.setLocalAiSessionAccess(token)
    let finish!: (value: Response) => void
    const fetcher = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const pending = kind === 'probe' ? ai.probeNodules() : kind === 'totalProbe' ? ai.probeLocalAi() : ai.organMaskApi.nodules({} as never)
    const signal = fetcher.mock.calls[0][1].signal
    expect(signal?.aborted).toBe(false)
    preference.setCtAiEnabled(false); preference.setCtAiEnabled(true)
    expect(signal?.aborted).toBe(true)
    finish(Response.json({detail:'local_ai_access_denied'}, {status:403}))
    await expect(pending).rejects.toThrow('ct-ai-disabled')
    expect(fetcher).toHaveBeenCalledTimes(1)
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(ready)))
    expect(await ai.getLocalAiCapabilities()).toEqual(ready)
  })

  it('rejects malformed detector metadata without affecting segmentation readiness', async () => {
    const { ai } = await setup(); ai.setLocalAiSessionAccess(token)
    const revision = ai.localAiApi.readiness!.value
    const report = { model: 'lung_nodule_ct_detection', bundle_version: '0.6.10', torch_version: '2.4.1', monai_version: '1.4.0', devices: ['cpu'] }
    for (const invalid of [null, { ...report, model: 'other' }, { ...report, bundle_version: '0.5' },
      { ...report, torch_version: '/private/path' }, { ...report, devices: [] }, { ...report, devices: ['mps'] }]) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(invalid)))
      await expect(ai.probeNodules()).rejects.toThrow('nodule-invalid-result')
    }
    expect(ai.localAiApi.readiness!.value).toBe(revision)
  })

  it.each([false, true])('automatically prepares after a successful probe (refresh during probe: %s)', async refreshDuringProbe => {
    const { ai } = await setup(); ai.setLocalAiSessionAccess(token)
    const { effectScope, ref } = await import('vue')
    const { flushPromises } = await import('@vue/test-utils')
    const { useLocalAi } = await import('../composables/segmentation/useLocalAi')
    let finish!: (response: Response) => void
    const organs = ['liver', 'spleen', 'kidney_left', 'kidney_right', ...Array.from({ length: 113 }, (_, i) => `organ_${i}`)]
    const caps = { ...ready, organs }
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/probe')) return new Promise<Response>(resolve => { finish = resolve })
      if (url.endsWith('/capabilities')) return new Response(JSON.stringify(caps))
      return new Response(JSON.stringify({ eligible: true, source_key: { workspace_id: 'w', series_id: 'ct', phase_id: null, data_revision: 'r' }, collection_revision: 0, submission_epoch: 'epoch' }))
    })
    vi.stubGlobal('fetch', fetcher)
    const scope = effectScope()
    const state = scope.run(() => useLocalAi({ target: ref({ viewId: 'ax', seriesId: 'ct', phaseId: null, confirmed: true, editing: false }) }))!
    try {
      await state.refresh(); expect(state.canStart.value).toBe(true)
      const probe = ai.probeLocalAi()
      expect(state.canStart.value).toBe(false); expect(state.descriptor.value).toBeNull()
      if (refreshDuringProbe) await state.refresh()
      await flushPromises()
      expect(fetcher).toHaveBeenCalledTimes(3)
      finish(new Response(JSON.stringify(caps))); await probe; await flushPromises()
      expect(state.capabilities.value?.organs).toHaveLength(117)
      expect(state.canStart.value).toBe(true)
      expect(fetcher).toHaveBeenCalledTimes(5)
      await flushPromises(); expect(fetcher).toHaveBeenCalledTimes(5)
    } finally { scope.stop() }
  })

  it('installs credentials before synchronous authority consumers request data', async () => {
    const { ai } = await setup()
    const { watch } = await import('vue')
    const fetcher = vi.fn(async () => new Response(JSON.stringify(ready)))
    vi.stubGlobal('fetch', fetcher)
    let result!: Promise<unknown>
    const stop = watch(ai.organMaskApi.authority, () => {
      result = ai.getLocalAiCapabilities().catch(error => error.message)
    }, { flush: 'sync' })
    try {
      ai.setLocalAiSessionAccess(token)
      expect(await result).toEqual(ready)
      const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
      expect(new Headers(init.headers).get('X-DicomVision-AI-Capability')).toBe(token)
      ai.setLocalAiSessionAccess(null)
      expect(await result).toBe('local_ai_unavailable')
      expect(fetcher).toHaveBeenCalledTimes(1)
      ai.setLocalAiSessionAccess(token)
      expect(await result).toEqual(ready)
      expect(() => ai.setLocalAiSessionAccess('invalid')).toThrow('local_ai_unavailable')
      expect(await result).toBe('local_ai_unavailable')
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally { stop() }
  })

  it.each(['failed', 'superseded', 'authority', 'disposed'] as const)('does not auto-prepare from a %s probe completion', async scenario => {
    const { ai } = await setup(); ai.setLocalAiSessionAccess(token)
    const { effectScope, ref } = await import('vue')
    const { flushPromises } = await import('@vue/test-utils')
    const { useLocalAi } = await import('../composables/segmentation/useLocalAi')
    const completions: ((response: Response) => void)[] = []
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('/probe')) return new Promise<Response>(resolve => completions.push(resolve))
      return new Response(JSON.stringify({ ...ready, organs: ['liver', 'spleen', 'kidney_left', 'kidney_right'], model_ready: false }))
    })
    vi.stubGlobal('fetch', fetcher)
    const scope = effectScope()
    const state = scope.run(() => useLocalAi({ target: ref({ viewId: 'ax', seriesId: 'ct', phaseId: null, confirmed: true, editing: false }) }))!
    try {
      await state.refresh()
      const probe = ai.probeLocalAi().catch(() => undefined)
      if (scenario === 'superseded') {
        const newer = ai.probeLocalAi().catch(() => undefined)
        completions[1](new Response(JSON.stringify({ detail: 'local_ai_probe_failed' }), { status: 503 }))
        await newer
      } else if (scenario === 'authority') ai.setLocalAiSessionAccess(null)
      else if (scenario === 'disposed') scope.stop()
      completions[0](scenario === 'failed'
        ? new Response(JSON.stringify({ detail: 'local_ai_probe_failed' }), { status: 503 })
        : new Response(JSON.stringify(ready)))
      await probe; await flushPromises()
      expect(state.canStart.value).toBe(false)
      expect(state.descriptor.value).toBeNull()
      expect(fetcher).toHaveBeenCalledTimes(scenario === 'superseded' ? 3 : 2)
    } finally { scope.stop() }
  })

  it('automatically recovers an already registered mask plane when a desktop session connects', async () => {
    const { ai } = await setup()
    const { effectScope, ref } = await import('vue')
    const { useOrganMasks } = await import('../composables/segmentation/useOrganMasks')
    const mask = { id: 'm', organ_code: 'liver', label: 'Liver', color: '#ff0000', visible: true, revision: 1, provenance: {} }
    const descriptor = { source_key: { workspace_id: 'w', series_id: 's', phase_id: null, data_revision: 'r' },
      collection_revision: 1, mask_epoch: 1, masks: [mask], confirmation_id: 'c', frame_id: 'f', sample_id: 'p', geometry_revision: 1 }
    const sample = { ...descriptor, width: 1, height: 1, thickness_mm: 1, pixel_to_lps: [],
      layers: [{ mask_id: 'm', mask_revision: 1, dtype: 'uint8', encoding: 'base64', data_base64: 'AQ==' }] }
    const fetcher = vi.fn(async (url: string, _init: RequestInit) => {
      if (url.includes('/segmentation/descriptor/')) return new Response(JSON.stringify(descriptor))
      if (url.endsWith('/segmentation/slice')) return new Response(JSON.stringify(sample))
      throw new Error('unexpected route')
    })
    vi.stubGlobal('fetch', fetcher)
    const scope = effectScope()
    const state = scope.run(() => useOrganMasks(ref({ viewId: 'ax', seriesId: 's', phaseId: null, confirmed: true, editing: false })))!
    try {
      state.present({ viewId: 'ax', seriesId: 's', reference: { confirmationId: 'c', frameId: 'f', sampleId: 'p', geometryRevision: 1, maskEpoch: 1 } })
      await state.idle()
      expect(state.error.value).toBe('local_ai_unavailable')
      expect(fetcher).not.toHaveBeenCalled()
      await ai.connectLocalAiDesktop({ getSessionAccess: async () => ({ backendOrigin: origin, capability: token }), configureEnvironment: vi.fn() })
      await state.idle()
      expect(state.error.value).toBeNull()
      expect(state.masks.value).toEqual([mask])
      expect(state.frameFor('ax')?.layers[0].pixels[0]).toBe(1)
      expect(state.canEdit.value).toBe(true)
      expect(fetcher).toHaveBeenCalledTimes(2)
      for (const [, init] of fetcher.mock.calls) expect(new Headers(init.headers).get('X-DicomVision-AI-Capability')).toBe(token)
    } finally { scope.stop() }
  })

  it('protects mask descriptor and sample routes without inference preflight', async () => {
    const { ai } = await setup(); ai.setLocalAiSessionAccess(token)
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'))
    vi.stubGlobal('fetch', fetcher)
    expect(ai.organMaskApi).toBeDefined()
    await ai.organMaskApi.descriptor('a/b', { confirmationId: 'c', frameId: 'f', sampleId: 's', geometryRevision: 2, maskEpoch: 3 })
    expect(fetcher.mock.calls[0][0]).toBe(origin + '/api/v1/segmentation/descriptor/a%2Fb?confirmation_id=c&frame_id=f&expected_geometry_revision=2')
    expect(fetcher.mock.calls[0][1].redirect).toBe('error')
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => { ai.setLocalAiSessionAccess(null); return {} } }))
    await expect(ai.organMaskApi.descriptor('a', { confirmationId: 'c', frameId: 'f', sampleId: 's', geometryRevision: 2, maskEpoch: 3 })).rejects.toThrow('local_ai_unavailable')
  })

  it('uses fixed typed job routes and rejects authority changes during JSON parsing', async () => {
    const { ai } = await setup(); ai.setLocalAiSessionAccess(token)
    const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify({ eligible: false, reason: 'unsupported-target', source_key: null, collection_revision: null })))
    vi.stubGlobal('fetch', fetcher)
    expect(typeof ai.localAiApi?.target).toBe('function')
    await ai.localAiApi.target('a/b')
    expect(fetcher.mock.calls[0]?.[0]).toBe(origin + '/api/v1/ai/targets/a%2Fb')
    vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => { ai.setLocalAiSessionAccess(null); return ready } }))
    await expect(ai.localAiApi.capabilities()).rejects.toThrow('local_ai_unavailable')
  })

  it('allows only finite error codes and never reflects host exception bodies', async () => {
    const { ai } = await setup(); ai.setLocalAiSessionAccess(token)
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ detail: 'local_ai_busy' }), { status: 409 }))
    await expect(ai.probeLocalAi()).rejects.toThrow(/^local_ai_busy$/)
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ detail: '/private/secret' }), { status: 503 }))
    await expect(ai.probeLocalAi()).rejects.toThrow(/^local_ai_request_failed$/)
  })

  it('replays typed submission identity only through the protected fixed Start route', async () => {
    const { ai } = await setup(); ai.setLocalAiSessionAccess(token)
    const command = { view_id: 'ax', series_id: 'ct', phase_id: null, data_revision: 'r', organs: ['liver'],
      device: 'auto' as const, config_generation: 7, submission_id: 'submission-1', submission_epoch: 'epoch-1' }
    const job = { id: 'job-1', workspace_id: 'w', source_key: { workspace_id: 'w', series_id: 'ct', phase_id: null, data_revision: 'r' },
      state: 'failed', stage: 'failed', error: 'cleanup-failed', result_summary: null, expires_at: null, cleanup_state: 'clear' }
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(job), { status: 202 }))
    vi.stubGlobal('fetch', fetcher)
    expect(await ai.localAiApi.start(command)).toEqual(job)
    expect(await ai.localAiApi.start(command)).toEqual(job)
    expect(fetcher.mock.calls[1]).toEqual(fetcher.mock.calls[0])
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe(origin + '/api/v1/ai/jobs'); expect(JSON.parse(init.body as string)).toEqual(command)
    expect(init.redirect).toBe('error'); expect(init.cache).toBe('no-store'); expect(init.credentials).toBe('omit')
    expect(new Headers(init.headers).get('X-DicomVision-AI-Capability')).toBe(token)
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ detail: 'idempotency-conflict' }), { status: 409 }))
    await expect(ai.localAiApi.start(command)).rejects.toThrow(/^idempotency-conflict$/)
  })

  it('sends only to the captured loopback backend, workspace in header, redirects disabled', async () => {
    const { ai } = await setup()
    const fetcher = vi.fn(async () => new Response(JSON.stringify(ready)))
    vi.stubGlobal('fetch', fetcher)
    ai.setLocalAiSessionAccess(token)
    expect(await ai.probeLocalAi()).toEqual(ready)
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(origin + '/api/v1/ai/probe')
    expect(init.redirect).toBe('error')
    expect(init.credentials).toBe('omit')
    expect(new Headers(init.headers).get('X-DicomVision-AI-Capability')).toBe(token)
    expect(new Headers(init.headers).get('X-DicomVision-Workspace-Id')).toBeTruthy()
    expect(JSON.stringify(localStorage) + JSON.stringify(sessionStorage)).not.toContain(token)
    const { api } = await import('./api')
    expect(JSON.stringify(api.defaults.headers)).not.toContain(token)
  })

  it('clears access on backend change, including change away and back', async () => {
    const { ai, base } = await setup()
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    ai.setLocalAiSessionAccess(token)
    base.setApiBaseURL('https://remote.test/api/v1')
    await expect(ai.getLocalAiCapabilities()).rejects.toThrow('local_ai_unavailable')
    expect(() => ai.setLocalAiSessionAccess(token)).toThrow()
    base.setApiBaseURL(origin + '/api/v1')
    await expect(ai.getLocalAiCapabilities()).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('retires the AI session if a duplicated tab changes workspace before opening a socket', async () => {
    let rotate!: () => void
    vi.stubGlobal('BroadcastChannel', class {
      onmessage?: (event: { data: object }) => void
      postMessage(value: { type: string; instanceId: string; workspaceId: string }) {
        if (value.type === 'probe') rotate = () => this.onmessage?.({ data: {
          type: 'conflict', instanceId: 'other', workspaceId: value.workspaceId, targetInstanceId: value.instanceId
        } })
      }
    })
    const { ai } = await setup()
    const identity = await import('./workspaceIdentity')
    const before = identity.getWorkspaceId()
    const fetcher = vi.fn(async () => Response.json(ready))
    vi.stubGlobal('fetch', fetcher)
    ai.setLocalAiSessionAccess(token)
    const authority = ai.localAiApi.authority!.value
    await vi.waitFor(() => expect(rotate).toBeTypeOf('function'))
    rotate()
    expect(identity.getWorkspaceId()).not.toBe(before)
    expect.soft(ai.localAiApi.authority!.value).not.toBe(authority)
    await expect(ai.getLocalAiCapabilities()).rejects.toThrow('local_ai_unavailable')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('has no credential after module reload or pagehide', async () => {
    const { ai } = await setup()
    ai.setLocalAiSessionAccess(token)
    window.dispatchEvent(new Event('pagehide'))
    await expect(ai.getLocalAiCapabilities()).rejects.toThrow()
    ai.setLocalAiSessionAccess(token)
    vi.resetModules()
    const next = await import('./localAi')
    await expect(next.getLocalAiCapabilities()).rejects.toThrow()
  })

  it('rejects mismatched and stale desktop IPC responses without sending a request', async () => {
    const { ai, base } = await setup()
    await expect(ai.connectLocalAiDesktop({ getSessionAccess: async () => ({ backendOrigin: 'http://127.0.0.1:8200', capability: token }), configureEnvironment: vi.fn() })).rejects.toThrow()
    await expect(ai.connectLocalAiDesktop({ getSessionAccess: async () => {
      base.setApiBaseURL('https://remote.test/api/v1')
      base.setApiBaseURL(origin + '/api/v1')
      return { backendOrigin: origin, capability: token }
    }, configureEnvironment: vi.fn() })).rejects.toThrow()
  })

  it('discards in-flight results on access change and sanitizes failed/redirected responses', async () => {
    const { ai } = await setup()
    ai.setLocalAiSessionAccess(token)
    vi.stubGlobal('fetch', async () => {
      ai.setLocalAiSessionAccess(null)
      return new Response(JSON.stringify(ready))
    })
    await expect(ai.probeLocalAi()).rejects.toThrow('local_ai_unavailable')
    ai.setLocalAiSessionAccess(token)
    vi.stubGlobal('fetch', async () => new Response('/private/secret ' + token, { status: 302 }))
    await expect(ai.probeLocalAi()).rejects.toThrow(/^local_ai_request_failed$/)
  })
})
