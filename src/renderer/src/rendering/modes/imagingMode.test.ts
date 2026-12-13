import { describe, expect, it, vi } from 'vitest'
import {
  ImagingModeController,
  createHybridPlaneProvider,
  createRemoteProvider,
  imagingModeController,
  type ViewportSemanticSnapshot
} from './imagingMode'
import { isClientSlicesEnabled } from '../slice/runtime'

function makeSnapshot(overrides: Partial<ViewportSemanticSnapshot> = {}): ViewportSemanticSnapshot {
  return {
    viewId: 'view-1',
    seriesId: 'series-1',
    viewType: 'Stack',
    sourceIdentity: 'series-1::2.25.100',
    dataVersion: 'ver-1',
    frameId: 'frame-1',
    sliceIndex: 4,
    patientCenterLps: [10, 20, 30],
    geometryKind: 'planar',
    windowWidth: 400,
    windowCenter: 40,
    pseudocolorPreset: 'bw',
    petUnit: null,
    transform: {
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDegrees: 0,
      flipX: false,
      flipY: false
    },
    measurementCount: 1,
    ...overrides
  }
}

describe('ImagingModeController', () => {
  it('performs atomic remote <-> hybrid-plane hot switch and bumps generation', async () => {
    const events: string[] = []
    const controller = new ImagingModeController('remote')
    controller.registerProvider(
      createRemoteProvider(async (snap) => {
        events.push(`activate:remote:${snap.viewId}:suspended=${controller.isViewportSuspended(snap.viewId)}`)
        return {
          ok: true,
          sourceIdentity: snap.sourceIdentity,
          dataVersion: snap.dataVersion,
          geometryKind: snap.geometryKind,
          unit: snap.petUnit
        }
      })
    )
    controller.registerProvider(
      createHybridPlaneProvider(async (snap) => {
        events.push(`activate:hybrid-plane:${snap.viewId}:suspended=${controller.isViewportSuspended(snap.viewId)}`)
        return {
          ok: true,
          sourceIdentity: snap.sourceIdentity,
          dataVersion: snap.dataVersion,
          geometryKind: snap.geometryKind,
          unit: snap.petUnit
        }
      })
    )

    const snap = makeSnapshot()
    const toHybrid = await controller.switchMode('hybrid-plane', [snap])
    expect(toHybrid).toMatchObject({ ok: true, mode: 'hybrid-plane', previousMode: 'remote', generation: 1, rolledBack: false })
    expect(controller.isClientSliceModeActive()).toBe(true)
    expect(controller.isViewportSuspended('view-1')).toBe(false)
    expect(events).toEqual(['activate:hybrid-plane:view-1:suspended=true'])

    const toRemote = await controller.switchMode('remote', [snap])
    expect(toRemote).toMatchObject({ ok: true, mode: 'remote', previousMode: 'hybrid-plane', generation: 2, rolledBack: false })
    expect(controller.isClientSliceModeActive()).toBe(false)
  })

  it('aborts earlier in-flight switch when superseded by rapid re-entrant switch', async () => {
    const controller = new ImagingModeController('remote')
    let abortedFirst = false
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    controller.registerProvider(
      createHybridPlaneProvider(async (snap, signal) => {
        signal.addEventListener('abort', () => {
          abortedFirst = true
        })
        await firstGate
        return { ok: true, sourceIdentity: snap.sourceIdentity, dataVersion: snap.dataVersion }
      })
    )
    controller.registerProvider(
      createRemoteProvider(async (snap) => ({
        ok: true,
        sourceIdentity: snap.sourceIdentity,
        dataVersion: snap.dataVersion
      }))
    )

    const snap = makeSnapshot()
    const firstPromise = controller.switchMode('hybrid-plane', [snap])
    const secondPromise = controller.switchMode('remote', [{ ...snap, viewId: 'view-2' }], { force: true })
    releaseFirst()

    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise])
    expect(abortedFirst).toBe(true)
    expect([...controller.suspendedViews]).toEqual([])
    expect(firstResult).toMatchObject({ ok: false, reason: 'superseded-by-newer-switch', generation: 1 })
    expect(secondResult).toMatchObject({ ok: true, mode: 'remote', generation: 2, rolledBack: false })
    expect(controller.mode.value).toBe('remote')
  })

  it('rolls back to previous confirmed mode on unsupported view or source mismatch', async () => {
    const rollbackReactivate = vi.fn(async (snap: ViewportSemanticSnapshot) => ({
      ok: true,
      sourceIdentity: snap.sourceIdentity,
      dataVersion: snap.dataVersion
    }))
    const targetDeactivate = vi.fn()
    const controller = new ImagingModeController('remote')
    controller.registerProvider(createRemoteProvider(rollbackReactivate))
    controller.registerProvider({
      ...createHybridPlaneProvider(async () => ({ ok: true, sourceIdentity: 'wrong-source', dataVersion: 'ver-1' })),
      deactivate: targetDeactivate
    })

    const threeDRejected = await controller.switchMode('hybrid-plane', [makeSnapshot({ viewType: '3D' })])
    expect(threeDRejected.ok).toBe(false)
    expect(threeDRejected.rolledBack).toBe(true)
    expect(threeDRejected.mode).toBe('remote')
    expect(threeDRejected.reason).toContain('3D')
    expect(controller.lastError.value).toContain('3D')

    const mismatchRejected = await controller.switchMode('hybrid-plane', [makeSnapshot({ viewType: 'Stack' })])
    expect(mismatchRejected.ok).toBe(false)
    expect(mismatchRejected.rolledBack).toBe(true)
    expect(mismatchRejected.reason).toBe('source-mismatch:view-1')
    expect(rollbackReactivate).toHaveBeenCalled()
    expect(controller.mode.value).toBe('remote')
  })

  it('rejects stale Remote hover responses when frameId or dataVersion mismatches active frame', () => {
    const controller = new ImagingModeController('remote')
    controller.recordRemoteFrameIdentity('view-1', 'frame-2', 'ver-1')

    expect(controller.shouldAcceptRemoteHover('view-1', { frameId: 'frame-2', dataVersion: 'ver-1', stale: false })).toBe(true)
    expect(controller.shouldAcceptRemoteHover('view-1', { frameId: 'frame-1', dataVersion: 'ver-1', stale: false })).toBe(false)
    expect(controller.shouldAcceptRemoteHover('view-1', { frameId: 'frame-2', dataVersion: 'ver-0', stale: false })).toBe(false)
    expect(controller.shouldAcceptRemoteHover('view-1', { frameId: 'frame-2', dataVersion: 'ver-1', stale: true })).toBe(false)
    expect(controller.shouldAcceptRemoteHover('view-1', { stale: false })).toBe(false)
  })

  it('updates runtime isClientSlicesEnabled() dynamically with singleton imagingModeController', async () => {
    const initial = imagingModeController.mode.value
    try {
      await imagingModeController.switchMode('hybrid-plane', [])
      expect(isClientSlicesEnabled()).toBe(true)
      await imagingModeController.switchMode('remote', [])
      expect(isClientSlicesEnabled()).toBe(false)
    } finally {
      await imagingModeController.switchMode(initial, [], { force: true })
    }
  })
})
