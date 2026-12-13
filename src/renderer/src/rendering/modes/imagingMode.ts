import { ref, type Ref } from 'vue'

export type ImagingMode = 'remote' | 'hybrid-plane' | 'hybrid-volume' | 'pure-client'
export type ViewportGeometryKind = 'planar' | 'curved' | 'unreferenced'

export interface ViewportTransformSnapshot {
  zoom: number
  panX: number
  panY: number
  rotationDegrees: number
  flipX: boolean
  flipY: boolean
}

export interface ViewportSemanticSnapshot {
  viewId: string
  seriesId: string
  viewType: string
  sourceIdentity: string
  sourceInstanceContentKey?: string | null
  dataVersion: string
  frameId: string | null
  sliceIndex: number
  patientCenterLps: readonly [number, number, number] | null
  geometryKind: ViewportGeometryKind
  windowWidth: number | null
  windowCenter: number | null
  pseudocolorPreset: string | null
  petUnit: string | null
  transform: ViewportTransformSnapshot
  measurementCount: number
}

export interface ProviderCapabilityResult {
  supported: boolean
  reason?: string
}

export interface ProviderActivationResult {
  ok: boolean
  frameId?: string
  dataVersion?: string
  sourceIdentity?: string
  geometryKind?: ViewportGeometryKind
  unit?: string | null
  reason?: string
}

export interface ImagingProvider {
  readonly mode: ImagingMode
  supportsView(snapshot: ViewportSemanticSnapshot): ProviderCapabilityResult
  activate(snapshot: ViewportSemanticSnapshot, signal: AbortSignal): Promise<ProviderActivationResult>
  deactivate?(viewId: string): Promise<void> | void
}

export interface ModeSwitchResult {
  ok: boolean
  mode: ImagingMode
  previousMode: ImagingMode
  generation: number
  rolledBack: boolean
  reason?: string
}

export interface RemoteFrameIdentity {
  frameId: string | null
  dataVersion: string | null
}

const HYBRID_PLANE_UNSUPPORTED_VIEWS = new Set(['3D', '4D'])

function freezeSnapshot(snapshot: ViewportSemanticSnapshot): ViewportSemanticSnapshot {
  return Object.freeze({
    ...snapshot,
    patientCenterLps: snapshot.patientCenterLps ? ([...snapshot.patientCenterLps] as const) : null,
    transform: Object.freeze({ ...snapshot.transform })
  })
}

export function createRemoteProvider(
  transportRebind?: (snapshot: ViewportSemanticSnapshot, signal: AbortSignal) => Promise<ProviderActivationResult>
): ImagingProvider {
  return {
    mode: 'remote',
    supportsView() {
      return { supported: true }
    },
    async activate(snapshot, signal) {
      if (signal.aborted) return { ok: false, reason: 'switch-cancelled' }
      if (transportRebind) return transportRebind(snapshot, signal)
      return {
        ok: true,
        frameId: snapshot.frameId ?? undefined,
        dataVersion: snapshot.dataVersion,
        sourceIdentity: snapshot.sourceIdentity,
        geometryKind: snapshot.geometryKind,
        unit: snapshot.petUnit
      }
    }
  }
}

export function createHybridPlaneProvider(
  transportActivate?: (snapshot: ViewportSemanticSnapshot, signal: AbortSignal) => Promise<ProviderActivationResult>
): ImagingProvider {
  return {
    mode: 'hybrid-plane',
    supportsView(snapshot) {
      if (HYBRID_PLANE_UNSUPPORTED_VIEWS.has(String(snapshot.viewType).toUpperCase())) {
        return { supported: false, reason: `hybrid-plane does not support viewType ${snapshot.viewType}` }
      }
      return { supported: true }
    },
    async activate(snapshot, signal) {
      if (signal.aborted) return { ok: false, reason: 'switch-cancelled' }
      if (transportActivate) return transportActivate(snapshot, signal)
      return {
        ok: true,
        frameId: snapshot.frameId ?? undefined,
        dataVersion: snapshot.dataVersion,
        sourceIdentity: snapshot.sourceIdentity,
        geometryKind: snapshot.geometryKind,
        unit: snapshot.petUnit
      }
    }
  }
}

export class ImagingModeController {
  readonly mode: Ref<ImagingMode>
  readonly generation: Ref<number>
  readonly switching: Ref<boolean>
  readonly lastError: Ref<string | null>
  readonly suspendedViews = new Set<string>()
  private readonly providers = new Map<ImagingMode, ImagingProvider>()
  private readonly remoteIdentities = new Map<string, RemoteFrameIdentity>()
  private activeAbort: AbortController | null = null
  private transitionDone: Promise<void> | null = null
  private readonly suspensionCounts = new Map<string, number>()

  constructor(initialMode: ImagingMode = 'remote') {
    this.mode = ref<ImagingMode>(initialMode)
    this.generation = ref<number>(0)
    this.switching = ref<boolean>(false)
    this.lastError = ref<string | null>(null)
    this.registerProvider(createRemoteProvider())
    this.registerProvider(createHybridPlaneProvider())
  }

  registerProvider(provider: ImagingProvider): void {
    this.providers.set(provider.mode, provider)
  }

  getProvider(mode: ImagingMode): ImagingProvider | undefined {
    return this.providers.get(mode)
  }

  isClientSliceModeActive(): boolean {
    return this.mode.value === 'hybrid-plane' || this.mode.value === 'hybrid-volume' || this.mode.value === 'pure-client'
  }

  isViewportSuspended(viewId: string): boolean {
    return this.suspendedViews.has(viewId)
  }

  recordRemoteFrameIdentity(viewId: string, frameId: string | null | undefined, dataVersion: string | null | undefined): void {
    if (!viewId) return
    if (!frameId && !dataVersion) {
      this.remoteIdentities.delete(viewId)
      return
    }
    this.remoteIdentities.set(viewId, {
      frameId: frameId ?? null,
      dataVersion: dataVersion ?? null
    })
  }

  clearRemoteFrameIdentity(viewId: string): void {
    this.remoteIdentities.delete(viewId)
  }

  getRemoteFrameIdentity(viewId: string): RemoteFrameIdentity | undefined {
    return this.remoteIdentities.get(viewId)
  }

  shouldAcceptRemoteHover(
    viewId: string,
    response: { frameId?: string | null; dataVersion?: string | null; stale?: boolean } | null | undefined,
    expected?: RemoteFrameIdentity
  ): boolean {
    if (!response) return false
    if (response.stale === true) return false
    const active = expected ?? this.remoteIdentities.get(viewId)
    if (!active) return true
    if (active.frameId && response.frameId !== active.frameId) return false
    if (active.dataVersion && response.dataVersion !== active.dataVersion) return false
    return true
  }

  async switchMode(
    targetMode: ImagingMode,
    snapshots: readonly ViewportSemanticSnapshot[],
    options?: { force?: boolean }
  ): Promise<ModeSwitchResult> {
    const previousMode = this.mode.value
    if (targetMode === previousMode && !options?.force && !this.switching.value) {
      return {
        ok: true,
        mode: previousMode,
        previousMode,
        generation: this.generation.value,
        rolledBack: false
      }
    }

    // Step 1: Freeze current semantic snapshots before mutating any state.
    const frozen = snapshots.map(freezeSnapshot)

    // Step 2: Increment generation, abort any in-flight switch, suspend edits/exports.
    this.activeAbort?.abort()
    const previousTransition = this.transitionDone
    let finishTransition!: () => void
    this.transitionDone = new Promise(resolve => { finishTransition = resolve })
    const controller = new AbortController()
    this.activeAbort = controller
    const switchGeneration = ++this.generation.value
    this.switching.value = true
    const switchedViewIds = frozen.map((snap) => snap.viewId)
    for (const id of switchedViewIds) {
      this.suspensionCounts.set(id, (this.suspensionCounts.get(id) ?? 0) + 1)
      this.suspendedViews.add(id)
    }

    const targetProvider = this.providers.get(targetMode)
    const previousProvider = this.providers.get(previousMode)
    const activatedTargetViews: string[] = []

    const rollback = async (reason: string): Promise<ModeSwitchResult> => {
      if (targetProvider?.deactivate) {
        for (const viewId of activatedTargetViews) {
          try {
            await targetProvider.deactivate(viewId)
          } catch {
            // Best-effort cleanup during rollback.
          }
        }
      }
      if (previousProvider) {
        const restoreController = new AbortController()
        for (const snapshot of frozen) {
          try {
            await previousProvider.activate(snapshot, restoreController.signal)
          } catch {
            // Best-effort restore of previous confirmed view state.
          }
        }
      }
      if (this.generation.value !== switchGeneration) {
        return {
          ok: false,
          mode: this.mode.value,
          previousMode,
          generation: switchGeneration,
          rolledBack: false,
          reason: 'superseded-by-newer-switch'
        }
      }
      if (this.generation.value === switchGeneration) {
        this.mode.value = previousMode
        this.lastError.value = reason
        this.switching.value = false
        this.activeAbort = null
      }
      return {
        ok: false,
        mode: previousMode,
        previousMode,
        generation: switchGeneration,
        rolledBack: true,
        reason
      }
    }

    try {
      // A cancelled provider may still be unwinding an asynchronous activation.
      // Finish its rollback before any later switch touches the same bindings.
      if (previousTransition) await previousTransition
      if (controller.signal.aborted) {
        return { ok: false, mode: this.mode.value, previousMode, generation: switchGeneration,
          rolledBack: false, reason: 'superseded-by-newer-switch' }
      }
      if (!targetProvider) {
        return await rollback(`provider-unavailable:${targetMode}`)
      }

      // Step 3: Validate capabilities and activate target provider per viewport.
      for (const snapshot of frozen) {
        if (controller.signal.aborted || this.generation.value !== switchGeneration) {
          return await rollback('switch-cancelled')
        }
        const capability = targetProvider.supportsView(snapshot)
        if (!capability.supported) {
          return await rollback(capability.reason ?? `unsupported-view:${snapshot.viewType}`)
        }
        const result = await targetProvider.activate(snapshot, controller.signal)
        if (result.ok) activatedTargetViews.push(snapshot.viewId)
        if (controller.signal.aborted || this.generation.value !== switchGeneration) {
          return await rollback('switch-cancelled')
        }
        if (!result.ok) {
          return await rollback(result.reason ?? `activation-failed:${snapshot.viewId}`)
        }
        if (result.sourceIdentity && result.sourceIdentity !== snapshot.sourceIdentity) {
          return await rollback(`source-mismatch:${snapshot.viewId}`)
        }
        if (result.dataVersion && snapshot.dataVersion && result.dataVersion !== snapshot.dataVersion) {
          return await rollback(`data-version-mismatch:${snapshot.viewId}`)
        }
        if (result.geometryKind && result.geometryKind !== snapshot.geometryKind) {
          return await rollback(`geometry-mismatch:${snapshot.viewId}`)
        }
        if (snapshot.measurementCount > 0 && result.unit !== undefined && snapshot.petUnit !== result.unit) {
          return await rollback(`unit-mismatch:${snapshot.viewId}`)
        }
      }

      if (controller.signal.aborted || this.generation.value !== switchGeneration) {
        return await rollback('switch-cancelled')
      }

      // Step 4: Retire old provider bindings and commit target mode atomically.
      if (previousProvider && previousProvider !== targetProvider && previousProvider.deactivate) {
        for (const snapshot of frozen) {
          await previousProvider.deactivate(snapshot.viewId)
        }
      }
      if (controller.signal.aborted) return await rollback('switch-cancelled')
      this.mode.value = targetMode
      this.lastError.value = null
      this.switching.value = false
      this.activeAbort = null
      return {
        ok: true,
        mode: targetMode,
        previousMode,
        generation: switchGeneration,
        rolledBack: false
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return await rollback(reason || 'switch-failed')
    } finally {
      for (const id of switchedViewIds) {
        const count = (this.suspensionCounts.get(id) ?? 1) - 1
        if (count > 0) this.suspensionCounts.set(id, count)
        else {
          this.suspensionCounts.delete(id)
          this.suspendedViews.delete(id)
        }
      }
      if (this.generation.value === switchGeneration) this.transitionDone = null
      finishTransition()
    }
  }
}

export const defaultImagingMode: ImagingMode =
  import.meta.env.VITE_CLIENT_SLICE_RENDERING === '1' ? 'hybrid-plane' : 'remote'

export const imagingModeController = new ImagingModeController(defaultImagingMode)
