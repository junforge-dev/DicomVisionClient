import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MprLocatorRequest, MprLocatorResponse } from '@shared/generated/backendApi'
import type { MprSegmentationConfig, ViewerTabItem } from '../../../types/viewer'
import MprVolumeLocator from './MprVolumeLocator.vue'

const env = vi.hoisted(() => ({
  post: vi.fn(), frame: vi.fn(),
  changed: () => {}, rotated: () => {}
}))
vi.mock('../../../composables/workspace/views/renderedImageUrlRegistry', () => ({ renderedFrameIdentity: env.frame }))
vi.mock('../../../services/typedApi', () => ({ postApi: env.post }))
vi.mock('../../../services/workspaceIdentity', () => ({
  getWorkspaceId: () => 'local', pinWorkspaceRequest: (owner: unknown, signal: AbortSignal) => ({ owner, signal }),
  onWorkspaceIdRotation: (cb: () => void) => { env.rotated = cb; return () => {} }
}))
vi.mock('../../../services/apiBase', () => ({
  getBackendOrigin: () => 'http://127.0.0.1:18188',
  onApiBaseURLChange: (cb: () => void) => { env.changed = cb; return () => {} }
}))

function props(revision = 5, image = 'A') {
  const config = {enabled: true, clientRevision: revision, opacity: .45, thresholdRegions: [{enabled: true, id: 'r', color: '#ff00ff', stats: {sampleCount: 1}}], voiSpheres: []} as unknown as MprSegmentationConfig
  const tab = {
    viewId: 'vr', viewType: 'MPR', viewportViewIds: { 'mpr-ax': 'ax' }, imageSrc: image,
    mprRevision: 7, mprSegmentationConfig: config
  } as ViewerTabItem
  return { source: image, tab, config, zh: true }
}
const locator = '[data-mpr-locator]'
const image = 'iVBORw0KGgoA'
function advance() {
  return vi.advanceTimersByTimeAsync(130).then(() => flushPromises())
}
beforeEach(() => {
  vi.useFakeTimers()
  env.frame.mockImplementation((source: string) => ({
    mode: 'remote', frameId: 'image', dataVersion: 'grid', volumeClipToken: source
  }))
  env.post.mockImplementation(async (_: unknown, request: MprLocatorRequest) => ({ ...request, png: image }))
})
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

describe('3D locator stays on the verified volume only', () => {
  it('shows the verified layer, withdraws it for a new selection and respects the hide button', async () => {
    const w = mount(MprVolumeLocator, {props: props()})
    await advance()
    expect(w.get(locator).attributes('src')).toBe('data:image/png;base64,' + image)
    expect(env.post.mock.calls[0][1]).toEqual({
      viewId: 'vr', mprViewId: 'ax', expectedMprRevision: 7, clientRevision: 5,
      frameId: 'image', dataVersion: 'grid', volumeClipToken: 'A', opacity: .45,
      palette: [{ kind: 'box', id: 'r', color: '#ff00ff' }]
    })
    env.post.mockImplementationOnce(async (_, request) => ({ ...request, png: '' }))
    await w.setProps(props(6))
    expect(w.find(locator).exists()).toBe(false)
    await advance()
    expect(w.text()).toContain('无投影点')
    await w.get('button').trigger('click')
    await w.setProps(props(7))
    await advance()
    expect(env.post).toHaveBeenCalledTimes(2)
    await w.get('button').trigger('click')
    await advance()
    expect(w.find(locator).exists()).toBe(true)
    w.unmount()
  })

  it('discards late A responses after camera A to B to A, even on identical logical frames', async () => {
    let late!: () => void
    env.post.mockImplementationOnce((_, request) => new Promise<MprLocatorResponse>(resolve => {
      late = () => resolve({...request, png: image + 'old'})
    }))
    const w = mount(MprVolumeLocator, {props: props()})
    await advance()
    await w.setProps(props(5, 'B'))
    await w.setProps(props(5, 'A'))
    await advance()
    expect(env.post.mock.calls[0][2].signal.aborted).toBe(true)
    late()
    await flushPromises()
    expect(w.get(locator).attributes('src')).toBe('data:image/png;base64,' + image)
    w.unmount()
  })

  it.each(['clientRevision','expectedMprRevision','mprViewId','viewId','volumeClipToken','frameId','dataVersion','palette','opacity','png'])(
    'refuses a response with mismatched %s', async field => {
      env.post.mockImplementationOnce(async (_, request) => ({ ...request, png: image, [field]: 'bad' }))
      const w = mount(MprVolumeLocator, {props: props()})
      await advance()
      expect(w.find(locator).exists()).toBe(false)
      expect(w.text()).toContain('不可用')
      w.unmount()
    })

  it.each(['clipping', 'table', 'unpresented', 'preview', 'revision', 'hidden', '4D'])(
    'skips projection on %s', async reason => {
      const p = props()
      if (reason === 'unpresented') p.source = ''
      if (reason === 'preview') env.frame.mockReturnValue(null)
      if (reason === 'revision') p.config = { ...p.config, clientRevision: 6 }
      if (reason === 'hidden') p.config = { ...p.config, enabled: false }
      if (reason === '4D') p.tab.viewType = '4D'
      if (reason === 'table') p.tab.volumeRenderOptions = {removeBed: true, clip: null}
      if (reason === 'clipping') p.tab.volumeRenderOptions = {removeBed: false, clip: {
        mode: 'inside', points:[{x: 0, y: 0}, {x: 0, y: 1}, {x: 1, y: 0}]
      }}
      const w = mount(MprVolumeLocator, {props: p})
      await advance()
      expect(env.post).not.toHaveBeenCalled()
      w.unmount()
    })
  it('updates only the enabled palette and opacity on local colour edits', async () => {
    const first = props()
    const w = mount(MprVolumeLocator, { props: first })
    await advance()
    const config = {
      ...first.config, opacity: .65,
      thresholdRegions: [{ ...first.config.thresholdRegions[0], color: '#11aacc' },
        { ...first.config.thresholdRegions[0], enabled: false, id: 'off' }],
      voiSpheres: [{ id: 'V', enabled: true, color: '#8910be', stats: {sampleCount: 1} }]
    } as MprSegmentationConfig
    await w.setProps({ config })
    expect(w.find(locator).exists()).toBe(false)
    await advance()
    expect(env.post.mock.calls[1][1]).toEqual({
      ...env.post.mock.calls[0][1], opacity: .65,
      palette: [{ kind: 'box', id: 'r', color: '#11aacc' }, { kind: 'sphere', id: 'V', color: '#8910be' }]
    })
    expect(w.find(locator).exists()).toBe(true)
    await w.setProps({config: { ...config,
      thresholdRegions: [{ ...config.thresholdRegions[0], label: 'Local note' }] }})
    await advance()
    expect(env.post).toHaveBeenCalledTimes(2)
    w.unmount()
  })

  it.each(['region', 'sphere'])('clears the layer on an uncommitted %s geometry', async kind => {
    const p = props()
    const w = mount(MprVolumeLocator, {props: p})
    await advance()
    expect(w.find(locator).exists()).toBe(true)
    const config = { ...p.config }
    const boxes = config.thresholdRegions
    if (kind === 'region') config.thresholdRegions = [{ ...boxes[0], stats: null }]
    else config.voiSpheres = [{ id: 'V', label: '', radiusMm: 10, centerWorld:[0,0,0], enabled: true, color:'#110011', stats:null }]
    await w.setProps({config})
    expect(w.find(locator).exists()).toBe(false)
    await advance()
    expect(env.post).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it.each(['dragging', 'changing PET units'])('withdraws the locator when %s', async reason => {
    const p = props()
    const w = mount(MprVolumeLocator, { props: p })
    await advance()
    expect(w.find(locator).exists()).toBe(true)
    const patch = reason === 'dragging'
      ? { mprSegmentationPreviewRevision: 5 }
      : { pendingMprPetUnit: {unit: 'source', views: ['ax']} }
    await w.setProps({tab: {...p.tab, ...patch}})
    expect(w.find(locator).exists()).toBe(false)
    await advance()
    expect(env.post).toHaveBeenCalledTimes(1)
    await w.setProps({tab: p.tab})
    await advance()
    expect(w.find(locator).exists()).toBe(true)
    w.unmount()
  })

  it.each(['changed', 'rotated'] as const)('clears on owner event %s', async name => {
    const w = mount(MprVolumeLocator, {props:props()})
    await advance()
    expect(w.find(locator).exists()).toBe(true)
    env[name]()
    await advance()
    expect(w.find(locator).exists()).toBe(false)
    w.unmount()
  })
})
