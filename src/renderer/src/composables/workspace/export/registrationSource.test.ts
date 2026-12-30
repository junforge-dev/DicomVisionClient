import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { numericPetDisplay, registerPresentedExportPane, tagEvidence, type PresentedFrameIdentity } from '../../../rendering/presentedExportFrame'
import type { ViewerTabItem } from '../../../types/viewer'
import { getApiBaseURL, setApiBaseURL } from '../../../services/apiBase'
import { getWorkspaceId, WORKSPACE_HEADER } from '../../../services/workspaceIdentity'
import { useFusionRegistrationLoad } from './useFusionRegistrationLoad'
import { useFusionRegistrationExport } from './useFusionRegistrationExport'
import { useSessionRegistrationSave } from './useSessionRegistrationSave'
import { registrationTarget } from './fusionRegistrationSource'

const post = vi.hoisted(() => vi.fn())
const artifact = vi.hoisted(() => vi.fn())
const download = vi.hoisted(() => vi.fn())
const ack = vi.hoisted(() => vi.fn())
vi.mock('../../../services/typedApi', () => ({
  postFusionRegistrationExport: post, postFusionRegistrationExportArtifact: artifact
}))
vi.mock('../../../platform/exporting', () => ({ saveBinaryFile: download }))
vi.mock('../../../services/socket', () => ({ emitViewOperationWithAck: ack }))

const viewId = 'overlay-of-selected-pair'
const paneRole = 'fusion-overlay-ax'
const ct = 'volume::' + 'a'.repeat(64)
const pt = 'volume::' + 'b'.repeat(64)
const pose = { translateRowMm: 1.3, translateColMm: -4, rotationDegrees: 6 }
const pair = { ctSeriesId: 'ct-1', petSeriesId: 'pt-2' }
const display = { petUnit: 'source', petWindowMin: 0, petWindowMax: 22.3439998626709 }
const checked = { supportsRegistrationCheck: true, supportsRegistrationSaveCheck: true,
  supportsRegistrationDisplayCheck: true, supportsRegistrationGeometryCheck: true,
  frameOfReferenceMatched: true, supportsLocalRegistrationDisplay: true }
const packet = () => ({ fusionInfo: { paneRole, ...pair, registration: { ...pose }, ...display, ...checked },
  sourceDataVersions: { 'ct-1': ct, 'pt-2': pt } })
const active = ref<ViewerTabItem | null>(null)
const notify = vi.fn(), markSaved = vi.fn()
let shown: PresentedFrameIdentity | null
let remove: () => void
let scope: EffectScope
function create(web = true, defaultDirectory = async () => '/local') {
  return scope.run(() => useFusionRegistrationExport({
    tab: () => active.value, zh: () => false, web: () => web, sourceName: () => 'PET',
    defaultDirectory, completeTitle: () => 'Complete', notify, markSaved
  }))!
}
function rotateServer() {
  const old = getApiBaseURL()
  setApiBaseURL('http://127.0.0.1:29345/api/v1')
  setApiBaseURL(old)
}
const result = { data: new Uint8Array([123]), fileCount: 1, mediaType: 'application/json', fileName: 'scan.br' }

beforeEach(() => {
  scope = effectScope()
  vi.resetAllMocks()
  active.value = {
    key: 'foreground', viewType: 'PETCTFusion', fusionSeriesIds: { ...pair },
    fusionViewIds: { [paneRole]: viewId }, fusionInfo: packet().fusionInfo
  } as unknown as ViewerTabItem
  shown = { mode: 'remote', dataVersion: ct, frameId: 'frame', ...tagEvidence(packet(), false) }
  remove = registerPresentedExportPane({
    matches: (id, key) => id === viewId && key === paneRole, readIdentity: () => shown,
    read: () => null, readNumericCorners: () => null
  })
  artifact.mockResolvedValue(result)
  post.mockResolvedValue({ directoryPath: '/local', fileCount: 1, seriesDescription: 'PET_Reg' })
  ack.mockResolvedValue(true)
})
afterEach(() => { scope.stop(); remove() })

describe.each(['remote', 'numeric'] as const)('displayed %s registration', mode => {
  it('copies the painted pose and both source versions, without following mutable transport objects', () => {
    const frame = packet()
    shown = { mode, dataVersion: ct, frameId: 'active', ...tagEvidence(frame, mode === 'numeric', display) }
    frame.fusionInfo.registration.translateRowMm = 99
    frame.sourceDataVersions['ct-1'] = 'changed'
    expect(registrationTarget(active.value, 'export')).toMatchObject({ viewId, expectedRegistration: pose })
    expect(registrationTarget(active.value, 'session')).toMatchObject({ viewId, expectedRegistration: pose })
  })
  it.each(['legacy', 'missing', 'different CT', 'different PET', 'incomplete', 'optimistic', 'invalid', 'drag', 'same sides', 'hidden'])(
    'blocks unchecked saves (%s)', async problem => {
      const frame = packet()
      if (problem === 'legacy') Object.assign(frame.fusionInfo, { supportsRegistrationCheck: false, supportsRegistrationSaveCheck: false })
      if (problem === 'missing') Reflect.deleteProperty(frame.fusionInfo.registration, 'rotationDegrees')
      if (problem === 'different CT') frame.fusionInfo.ctSeriesId = 'else'
      if (problem === 'different PET') frame.fusionInfo.petSeriesId = 'else'
      if (problem === 'incomplete') frame.sourceDataVersions['pt-2'] = ''
      if (problem === 'optimistic') active.value!.fusionInfo!.registration.translateColMm = 0
      if (problem === 'invalid') frame.fusionInfo.registration.rotationDegrees = Infinity
      if (problem === 'drag') active.value!.fusionRegistrationDragActive = true
      if (problem === 'same sides') active.value!.fusionSeriesIds!.petSeriesId = pair.ctSeriesId
      shown = problem === 'hidden' ? null : { mode, dataVersion: ct, frameId: 'f', ...tagEvidence(frame, mode === 'numeric', display) }
      const dialog = create()
      await dialog.open()
      await dialog.save()
      expect(dialog.error.value).toBeTruthy()
      expect(dialog.blocked.value).toBe(true)
      expect(typeof registrationTarget(active.value, 'session')).toBe('string')
      expect(artifact).not.toHaveBeenCalled()
    })
})

describe('registration display snapshot', () => {
  function paint(local = display, support = true) {
    const frame = packet()
    frame.fusionInfo.supportsLocalRegistrationDisplay = support
    shown = { mode: 'numeric', dataVersion: ct, frameId: 'current', ...tagEvidence(frame, true, local) }
  }

  it.each([true, false])('verifies the unrounded server display and saves the actual local PET layer (web %s)', async web => {
    const layer = { center: 6.7032, width: 13.4064 }
    const painted = numericPetDisplay({
      fusion: { paneRole }, petUnit: 'source', layers: { pet: layer }
    } as unknown as Parameters<typeof numericPetDisplay>[0])
    const local = { ...display, petWindowMax: 13.4064 }
    expect(painted).toEqual(local)
    paint(painted)
    layer.width = 1
    painted!.petWindowMax = 8
    expect(registrationTarget(active.value, 'export')).toBe('pending')
    Object.assign(active.value!.fusionInfo!, local)
    const dialog = create(web)
    await dialog.open()
    expect(dialog.reviewed.value).toEqual({ ...pose, ...local })
    await dialog.save()
    expect(web ? artifact : post).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      mode: 'newDicom', expectedPetDisplay: display, displayedPetSettings: local
    }), expect.anything())
  })

  it('keeps very small, distinct numeric windows distinct from the last server response', () => {
    const frame = packet()
    frame.fusionInfo.petWindowMax = 2e-9
    const local = { ...display, petWindowMax: 3e-9 }
    Object.assign(active.value!.fusionInfo!, local)
    shown = { mode: 'numeric', dataVersion: ct, frameId: 'small', ...tagEvidence(frame, true, local) }
    expect(registrationTarget(active.value, 'export')).toMatchObject({
      display: { expectedPetDisplay: { petWindowMax: 2e-9 }, displayedPetSettings: local }
    })
  })

  it('blocks a review between a PET unit request and the final pane acknowledgement', async () => {
    active.value!.pendingFusionPetUnit = { unit: 'SUVbw', views: [viewId] }
    const dialog = create()
    await dialog.open()
    expect(dialog.blocked.value).toBe(true)
    expect(dialog.canRetry.value).toBe(true)
    await dialog.save()
    expect(artifact).not.toHaveBeenCalled()
    active.value!.pendingFusionPetUnit = null
    await dialog.retry()
    expect(dialog.blocked.value).toBe(false)
    expect(dialog.canRetry.value).toBe(false)
    expect(artifact).not.toHaveBeenCalled()
    expect(dialog.reviewed.value).toEqual({ ...pose, ...display })
    await dialog.save()
    expect(artifact).toHaveBeenCalledTimes(1)
  })

  it.each(['tab', 'server', 'position'])('does not retarget a retry after a %s change', async change => {
    shown = null
    const dialog = create()
    await dialog.open()
    expect(dialog.canRetry.value).toBe(true)
    if (change === 'tab') {
      const a = active.value!
      active.value = { ...a, key: 'another' }
      active.value = a
    }
    if (change === 'server') rotateServer()
    if (change === 'position') {
      active.value!.fusionInfo!.registration.rotationDegrees = 88
      active.value!.fusionInfo!.registration.rotationDegrees = pose.rotationDegrees
    }
    paint()
    expect(dialog.canRetry.value).toBe(false)
    await dialog.retry()
    await dialog.save()
    expect(artifact).not.toHaveBeenCalled()
  })

  it('takes the source unit for review from the rendered PET side without adding it to the numeric contract', async () => {
    const frame = { ...packet(), petInfo: { seriesId: pair.petSeriesId, sourceUnit: 'BQML' } }
    shown = { mode: 'remote', dataVersion: ct, frameId: 'frame', ...tagEvidence(frame, false) }
    const dialog = create()
    await dialog.open()
    expect(dialog.reviewed.value?.sourceUnit).toBe('BQML')
    await dialog.save()
    expect(artifact.mock.calls[0][0].expectedPetDisplay).toEqual(display)
    frame.petInfo.seriesId = 'different'
    shown = { mode: 'remote', dataVersion: ct, frameId: 'later', ...tagEvidence(frame, false) }
    await dialog.open()
    expect(dialog.reviewed.value?.sourceUnit).toBeUndefined()
  })

  it('requires the local-display contract only when values diverge', () => {
    paint(display, false)
    expect(registrationTarget(active.value, 'export')).toMatchObject({ display: { expectedPetDisplay: display } })
    const local = { ...display, petWindowMin: 1 }
    Object.assign(active.value!.fusionInfo!, local)
    paint(local, false)
    expect(registrationTarget(active.value, 'export')).toBe('upgrade')
    expect(registrationTarget(active.value, 'session')).toMatchObject({ expectedRegistration: pose })
  })

  it('refuses a stale or absent layer even when the numeric header looks current', async () => {
    shown = { mode: 'numeric', dataVersion: ct, frameId: 'new', ...tagEvidence(packet(), true) }
    expect(registrationTarget(active.value, 'export')).toBe('pending')
    paint()
    const dialog = create()
    await dialog.open()
    paint({ ...display, petWindowMin: 1 })
    await dialog.save()
    expect(artifact).not.toHaveBeenCalled()
  })

  it('invalidates an open review after any intermediate window update', async () => {
    const dialog = create()
    await dialog.open()
    Object.assign(active.value!.fusionInfo!, { petWindowMax: 11 })
    Object.assign(active.value!.fusionInfo!, display)
    await dialog.save()
    expect(artifact).not.toHaveBeenCalled()
  })

  it.each(['unit', 'upgrade'])('keeps .br available but prevents unsupported DICOM export (%s)', async block => {
    const frame = packet()
    if (block === 'unit') frame.fusionInfo.petUnit = 'SUVbw'
    else frame.fusionInfo.supportsRegistrationGeometryCheck = false
    Object.assign(active.value!.fusionInfo!, frame.fusionInfo)
    shown = { mode: 'remote', dataVersion: ct, frameId: 'frame', ...tagEvidence(frame, false) }
    const dialog = create()
    await dialog.open()
    expect(dialog.deriveBlock.value).toBe(block)
    expect(dialog.mode.value).toBe('br')
    dialog.mode.value = 'newDicom'
    await dialog.save()
    expect(artifact).not.toHaveBeenCalled()
    dialog.mode.value = 'br'
    await dialog.save()
    expect(artifact).toHaveBeenCalledTimes(1)
  })

  it('requires an intentional confirmation before deriving across reference frames', async () => {
    const frame = packet()
    frame.fusionInfo.frameOfReferenceMatched = false
    shown = { mode: 'remote', dataVersion: ct, frameId: 'frame', ...tagEvidence(frame, false) }
    const dialog = create()
    await dialog.open()
    expect(dialog.confirmGeometry.value).toBe(true)
    await dialog.save()
    expect(artifact).not.toHaveBeenCalled()
    dialog.confirmed.value = true
    dialog.mode.value = 'br'
    dialog.mode.value = 'newDicom'
    expect(dialog.confirmed.value).toBe(false)
    dialog.confirmed.value = true
    await dialog.save()
    expect(artifact).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('retains a checked .br alternative when geometry is insufficient (web %s)', async web => {
    const body = { detail: { code: 'fusion-registration-geometry', message: 'PRIVATE' } }
    const send = web ? artifact : post
    send.mockRejectedValueOnce({ response: { status: 422,
      data: web ? new TextEncoder().encode(JSON.stringify(body)).buffer : body } })
    const dialog = create(web)
    await dialog.open()
    await dialog.save()
    expect(dialog.deriveBlock.value).toBe('geometry')
    expect(dialog.mode.value).toBe('br')
    expect(dialog.error.value).toBeNull()
    expect(notify).not.toHaveBeenCalled()
    await dialog.save()
    expect(send).toHaveBeenCalledTimes(2)
    expect(notify).toHaveBeenCalledTimes(1)
  })
})

describe('registration export lifecycle', () => {
  it.each([true, false])('binds a single request to the selected pose and workspace (web %s)', async web => {
    const dialog = create(web)
    await dialog.open()
    dialog.mode.value = 'br'
    await Promise.all([dialog.save(), dialog.save()])
    const send = web ? artifact : post
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      viewId, mode: 'br', expectedRegistration: pose, expectedPetDisplay: display, ...(web ? {} : { outputDirectory: '/local' })
    }), expect.objectContaining({ baseURL: getApiBaseURL(), headers: { [WORKSPACE_HEADER]: getWorkspaceId() } }))
    expect(download).toHaveBeenCalledTimes(web ? 1 : 0)
    expect(markSaved).toHaveBeenCalledTimes(1)
    expect(ack).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(1)
  })
  it.each(['tab', 'pose', 'owner', 'reply', 'stale source', 'old response', 'dismiss', 'error'])(
    'does not publish to a different view (%s)', async change => {
      const dialog = create()
      await dialog.open()
      function switchTabs() {
        const original = active.value!
        active.value = { ...original, key: 'other' }
        active.value = original
      }
      if (change === 'tab') switchTabs()
      if (change === 'pose') {
        active.value!.fusionInfo!.registration.rotationDegrees = 0
        active.value!.fusionInfo!.registration.rotationDegrees = pose.rotationDegrees
      }
      if (change === 'owner') rotateServer()
      if (change === 'reply') artifact.mockImplementationOnce(async () => { switchTabs(); return result })
      if (change === 'dismiss') artifact.mockImplementationOnce(async () => { dialog.close(); return result })
      if (change === 'stale source') shown!.sourceDataVersions!['pt-2'] = 'volume::' + 'e'.repeat(64)
      if (change === 'old response') artifact.mockRejectedValueOnce({ response: { status: 409 } })
      if (change === 'error') artifact.mockRejectedValueOnce(new Error('/Users/secret/id'))
      await dialog.save()
      expect(markSaved).not.toHaveBeenCalled()
      expect(notify).not.toHaveBeenCalled()
      expect(download).not.toHaveBeenCalled()
      if (['tab', 'pose', 'owner', 'stale source'].includes(change)) expect(artifact).not.toHaveBeenCalled()
      if (change === 'error') expect(dialog.error.value).not.toContain('secret')
      if (change === 'old response') expect(dialog.error.value).toContain('Reopen fusion')
      await dialog.open()
      await dialog.save()
      expect(download).toHaveBeenCalledTimes(1)
    })
  it('ignores a late default after the user has typed a destination', async () => {
    let done!: (v: string) => void
    const dialog = create(false, () => new Promise<string>(resolve => { done = resolve }))
    const pending = dialog.open()
    dialog.output.value = '/picked'
    done('/early')
    await pending
    expect(dialog.output.value).toBe('/picked')
  })
})

describe('session save', () => {
  it.each(['confirmed', 'failed', 'rotated', 'switched', 'unsupported'])('reports only a checked same-session save (%s)', async status => {
    const save = scope.run(() => useSessionRegistrationSave(() => active.value, () => false, notify, markSaved))!
    if (status === 'unsupported') shown!.registration!.canSave = false
    if (status === 'failed') ack.mockResolvedValue(false)
    const pending = save()
    if (status === 'rotated') rotateServer()
    if (status === 'switched') {
      const tab = active.value!
      active.value = null
      active.value = tab
    }
    await pending
    await flushPromises()
    if (status === 'unsupported') expect(ack).not.toHaveBeenCalled()
    else expect(ack).toHaveBeenCalledExactlyOnceWith({
      viewId, opType: 'fusionRegistration', subOpType: 'save', expectedRegistration: pose
    })
    if (status === 'confirmed') expect(notify).toHaveBeenCalledWith(expect.stringContaining('session'), 'success')
    else if (status === 'switched' || status === 'rotated') expect(notify).not.toHaveBeenCalled()
    else expect(notify).toHaveBeenCalledWith(expect.any(String), 'error')
    expect(markSaved).toHaveBeenCalledTimes(status === 'confirmed' ? 1 : 0)
  })
})

describe('server acceptance and presentation are separate', () => {
  it.each(['paint', 'server', 'wrong view', 'connection', 'ack only', 'wrong pose'])(
    'does not announce a loaded registration before its visible overlay (%s)', async change => {
      vi.useFakeTimers()
      try {
        const load = scope.run(() => useFusionRegistrationLoad(() => active.value, () => false, notify))!
        const next = { ...pose, translateRowMm: 8.5 }
        if (change === 'server') ack.mockResolvedValueOnce(false)
        const pending = load({ registration: next })
        await vi.advanceTimersByTimeAsync(32)
        if (change !== 'server') expect(notify).not.toHaveBeenCalled()
        if (change === 'connection') rotateServer()
        if (change === 'wrong view') {
          const original = active.value
          active.value = null
          active.value = original
        }
        if (change !== 'ack only') {
          active.value!.fusionInfo!.registration = { ...next }
          await vi.advanceTimersByTimeAsync(64)
          expect(notify).not.toHaveBeenCalledWith(expect.any(String), 'success')
          if (change !== 'wrong pose') shown!.registration!.translateRowMm = next.translateRowMm
        }
        await vi.advanceTimersByTimeAsync(5200)
        await pending
        if (change === 'server') expect(notify).toHaveBeenCalledWith(expect.stringContaining('Unable'), 'error')
        else if (change === 'paint') expect(notify).toHaveBeenCalledWith('Registration data loaded.', 'success')
        else if (change === 'wrong view' || change === 'connection') expect(notify).not.toHaveBeenCalled()
        else expect(notify).toHaveBeenCalledWith(expect.stringContaining('unconfirmed'), 'warning')
      } finally {
        vi.useRealTimers()
      }
    })
})
