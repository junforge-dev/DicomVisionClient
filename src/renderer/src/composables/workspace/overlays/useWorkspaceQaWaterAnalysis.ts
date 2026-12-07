import { computed, onScopeDispose, ref, shallowReactive, watch, type ComputedRef, type Ref } from 'vue'
import { isAxiosError } from 'axios'
import type { QaWaterGeometryPayload } from '@shared/generated/backendApi'
import type { WaterGeometryEditor } from '../../qa/waterPhantomQa'
import { activeWaterCircle, type WaterCircle, type WaterEdit } from '../../qa/waterCircle'
import type { QaWaterAnalysis, QaWaterMetricKey, ViewerTabItem } from '../../../types/viewer'
import type { QaWaterMetricPreference } from '../../ui/useUiPreferences'
import { isExternalAirOperation, isPhantomQaOperation } from '../../qa/qaOperations'
import { airLayout, airRows, copyAirCircle, nextAirId, type AirEdit, type AirPlacementControls } from '../../qa/airPlacement'
import { parseSliceLabel } from '../slices/useKeySliceStars'
import { airSnapshotKey, readAirSnapshot, writeAirSnapshot, forgetAirSnapshot } from '../../qa/airSnapshotStore'
import { waterSnapshotKey, readWaterSnapshot, writeWaterSnapshot, forgetWaterSnapshot, captureWaterSnapshot } from '../../qa/waterSnapshotStore'

export interface WorkspaceQaWaterAnalysisOptions {
  activeOperation: Readonly<Ref<string>>
  activeTab: Readonly<Ref<ViewerTabItem | null>>
  qaWaterMetrics: ComputedRef<QaWaterMetricPreference[]>
  scope?: Readonly<Ref<string>>
}

interface AirHistoryStep {
  before?: AirEdit
  after: AirEdit
  emptyBaselineReason?: string
}

function sameSlice(a: AirEdit['sourceSlice'] | null | undefined, b: AirEdit['sourceSlice']) {
  return a?.seriesId === b.seriesId && a?.sopInstanceUid === b.sopInstanceUid && a?.index === b.index
}

function matchesLayout(result: QaWaterAnalysis, edit: AirEdit) {
  if (result.status !== 'ready' || !sameSlice(result.sample?.sourceSlice,edit.sourceSlice)) return false
  if (edit.fingerprint && result.sample?.sourceFingerprint !== edit.fingerprint) return false
  const actual = airLayout(result)
  return actual.length === edit.placements.length && actual.every((r,i) => {
    const expected = edit.placements[i]
    return r.id === expected.id && r.diameterMm === expected.diameterMm && r.center.every((v,j) => v === expected.center[j])
  })
}

function matchesWaterLayout(result: QaWaterAnalysis, edit: WaterEdit) {
  const sample = result.sample
  return result.status === 'ready' && !!sample && sameSlice(sample.sourceSlice,edit.sourceSlice) &&
    edit.waterPlacements.every(p => {
      const roi = result.rois.find(r => r.id === p.id)
      return roi?.sourceCenter?.every((v,i) => v === p.center[i]) && roi.sourceRadii?.every(
        (r,i) => Math.abs(2*r*sample.spacingXY[i] - p.diameterMm) < 1e-6)
    })
}

export function useWorkspaceQaWaterAnalysis(options: WorkspaceQaWaterAnalysisOptions) {
  const qaWaterAnalysis = ref<QaWaterAnalysis | null>(null)
  const cache = new Map<string, QaWaterAnalysis>()
  let requestId = 0
  let sampling = false
  let pending: {key: string; id: number} | null = null
  const layouts = new Map<string, AirEdit>()
  const waterLayouts = shallowReactive(new Map<string, WaterEdit>())
  // Consult disk only on first use of the source in this view, never over an open edit.
  const openedWaterSlices = new Set<string>()
  const waterHistories = shallowReactive(new Map<string, {states:WaterCircle[][]; cursor:number}>())
  const waterSelections = shallowReactive(new Map<string,string>())
  const histories = shallowReactive(new Map<string, { steps: AirHistoryStep[]; cursor: number }>())
  const history = computed(() => histories.get(options.activeTab.value?.viewId ?? ''))
  const armed = ref(false), busy = ref(false), diameter = ref(20), editError = ref('')
  const dragging = ref(false)
  const selectedId = ref('')
  const storageRevision = ref(0)
  let adding = false
  watch(qaWaterAnalysis, result => {
    const rows = airRows(result?.metrics)
    if (!rows.some(row => row.id === selectedId.value)) selectedId.value = rows[0]?.id ?? ''
  }, {flush:'sync'})
  const layoutKey = (viewId: string, index: number) => JSON.stringify([viewId, index])
  const available = computed(() => isExternalAirOperation(options.activeOperation.value) &&
    Boolean(qaWaterAnalysis.value?.sample?.sourceSlice && qaWaterAnalysis.value.source === options.activeTab.value?.imageSrc))
  const historyEnabled = computed(() => available.value && !armed.value && !busy.value && !dragging.value)
  const fingerprint = computed(() => available.value ? qaWaterAnalysis.value?.sample?.sourceFingerprint : null)
  function onStorage(event: StorageEvent) {
    const fp = fingerprint.value
    const waterFp = waterFingerprint.value
    if (event.key === null || (fp && event.key === airSnapshotKey(fp)) ||
        (waterFp && event.key === waterSnapshotKey(waterFp))) storageRevision.value++
  }
  window.addEventListener('storage', onStorage)
  onScopeDispose(() => {
    requestId++
    pending = null
    window.removeEventListener('storage', onStorage)
  })
  const stored = computed(() => {
    void storageRevision.value
    return fingerprint.value ? readAirSnapshot(fingerprint.value) : null
  })
  const snapshotState = computed(() => {
    const entry = stored.value
    if (!entry || entry.state === 'absent') return 'none' as const
    if (entry.state !== 'ready') return entry.state
    const result = qaWaterAnalysis.value
    return result?.status === 'ready' && selectedId.value === entry.selected &&
      JSON.stringify(airLayout(result)) === JSON.stringify(entry.placements) ? 'saved' as const : 'modified' as const
  })
  const canSave = computed(() => historyEnabled.value && !!fingerprint.value && qaWaterAnalysis.value?.status === 'ready' &&
    !['saved','invalid','unavailable'].includes(snapshotState.value))
  const canForget = computed(() => historyEnabled.value && ['saved','modified','invalid'].includes(snapshotState.value))
  const canUndo = computed(() => historyEnabled.value && (history.value?.cursor ?? 0) > 0)
  const canRedo = computed(() => historyEnabled.value && !!history.value && history.value.cursor < history.value.steps.length)
  const metrics = computed<QaWaterMetricKey[]>(() => isExternalAirOperation(options.activeOperation.value)
    ? ['air'] : options.qaWaterMetrics.value.filter(metric => metric.enabled).map(metric => metric.key))
  const qaWaterAnalysisKey = computed(() => {
    const tab = options.activeTab.value
    return isPhantomQaOperation(options.activeOperation.value) && tab?.viewType === 'Stack' && tab.viewId && tab.imageSrc
      ? JSON.stringify([options.activeOperation.value, options.scope?.value, tab.key, tab.viewId, tab.imageSrc, metrics.value,waterGeometry.value?.settings])
      : ''
  })

  const geometryBySlice = shallowReactive(new Map<string,QaWaterGeometryPayload>())
  const activeSliceKey = computed(() => {
    const tab = options.activeTab.value
    const index = parseSliceLabel(tab?.sliceLabel)?.index
    return tab?.viewId && index != null ? layoutKey(tab.viewId,index) : null
  })
  const selectedWaterId = computed({
    get: () => waterSelections.get(activeSliceKey.value ?? '') ?? '',
    set: id => { if (activeSliceKey.value) waterSelections.set(activeSliceKey.value,id) }
  })
  const waterGeometry = computed<WaterGeometryEditor | undefined>(() => {
    const viewId = options.activeTab.value?.viewId
    if (!viewId || !isPhantomQaOperation(options.activeOperation.value) || isExternalAirOperation(options.activeOperation.value)) return
    const uniformity = metrics.value.includes('uniformity'), noise = metrics.value.includes('noise')
    const water = uniformity || metrics.value.includes('accuracy')
    if (!water && !noise) return
    const key = activeSliceKey.value
    if (!key) return
    return {viewId:key,uniformity,noise,water,settings:geometryBySlice.get(key),hasEdits:waterLayouts.has(key),
      apply(settings) {
        if (busy.value || dragging.value || key !== activeSliceKey.value) return
        openedWaterSlices.add(key)
        const priorKey = qaWaterAnalysisKey.value
        waterHistories.delete(key)
        const edited = waterLayouts.delete(key)
        if (settings) geometryBySlice.set(key,settings)
        else geometryBySlice.delete(key)
        if (edited) {
          for (const [k,v] of cache) if (v.viewId === viewId && v.sample && layoutKey(viewId,v.sample.index) === key) cache.delete(k)
          if (priorKey === qaWaterAnalysisKey.value) void refreshQaWaterAnalysis()
        }
      }}
  })

  function clearQaWaterAnalysis() {
    requestId++
    pending = null
    cache.clear()
    layouts.clear()
    geometryBySlice.clear()
    waterLayouts.clear()
    openedWaterSlices.clear()
    waterSelections.clear()
    waterHistories.clear()
    histories.clear()
    qaWaterAnalysis.value = null
  }

  async function refreshQaWaterAnalysis(key = qaWaterAnalysisKey.value) {
    const id = ++requestId
    const viewId = options.activeTab.value?.viewId
    if (!key || !viewId) {
      pending = null
      qaWaterAnalysis.value = null
      return
    }
    qaWaterAnalysis.value = { viewId, viewportKey: 'single', rois: [], status: 'loading' }
    pending = {key,id}
    if (sampling) return
    sampling = true
    try {
      while (pending) {
        const next = pending
        pending = null
        await sample(next.key,next.id)
      }
    } finally {
      sampling = false
    }
  }

  async function sample(key: string, id: number) {
    const tab = options.activeTab.value
    if (!tab?.viewId || !tab.imageSrc || id !== requestId || key !== qaWaterAnalysisKey.value) return
    const {viewId, imageSrc} = tab
    const requested = metrics.value
    try {
      const { analyzeWaterPhantomView } = await import('../../qa/waterPhantomQa')
      if (id !== requestId || key !== qaWaterAnalysisKey.value) return
      const index = parseSliceLabel(tab.sliceLabel)?.index
      const edit = index != null && isExternalAirOperation(options.activeOperation.value)
        ? layouts.get(layoutKey(viewId, index)) : undefined
      const saved = !isExternalAirOperation(options.activeOperation.value) && index != null ? waterLayouts.get(layoutKey(viewId,index)) : undefined
      const circles = saved?.waterPlacements.filter(p => activeWaterCircle(p.id, requested))
      const waterEdit = saved && circles?.length ? {sourceSlice:saved.sourceSlice,waterPlacements:circles} : undefined
      let result = waterEdit ? await analyzeWaterPhantomView(viewId,'single',requested,imageSrc,waterEdit,waterGeometry.value?.settings)
        : edit ? await analyzeWaterPhantomView(viewId, 'single', requested, imageSrc, edit)
        : waterGeometry.value?.settings ? await analyzeWaterPhantomView(viewId, 'single', requested, imageSrc, undefined, waterGeometry.value.settings)
        : await analyzeWaterPhantomView(viewId, 'single', requested, imageSrc)
      if (id !== requestId || key !== qaWaterAnalysisKey.value) return
      if (edit && !matchesLayout(result,edit)) throw new Error('Air layout changed')
      if (waterEdit && result.status === 'ready' && !matchesWaterLayout(result, waterEdit)) throw new Error('Water layout changed')
      const fp = result.sample?.sourceFingerprint, target = result.sample?.sourceSlice
      if (fp && target && waterGeometry.value && activeSliceKey.value === layoutKey(viewId,target.index) &&
          !openedWaterSlices.has(activeSliceKey.value)) {
        const slice = activeSliceKey.value
        const record = readWaterSnapshot(fp)
        if (record.state === 'ready') {
          const layout = record.layout
          const edit = {sourceSlice:target,waterPlacements:layout.placements.filter(p=>activeWaterCircle(p.id,requested))}
          try {
            const restored = await analyzeWaterPhantomView(viewId,'single',requested,imageSrc,edit,layout.geometry ?? undefined)
            if (id !== requestId || key !== qaWaterAnalysisKey.value) return
            const current = readWaterSnapshot(fp)
            if (openedWaterSlices.has(slice) || current.state !== 'ready' ||
                JSON.stringify(current.layout) !== JSON.stringify(layout)) throw new Error('Saved layout changed')
            if (restored.sample?.sourceFingerprint !== fp || !matchesWaterLayout(restored,edit)) throw new Error('Invalid restored result')
            if (layout.placements.length) waterLayouts.set(slice,{sourceSlice:target,waterPlacements:layout.placements})
            if (layout.geometry) geometryBySlice.set(slice,layout.geometry)
            selectedWaterId.value = layout.selected
            // The restored result is already sampled with these settings. Seed the new key before the watcher runs.
            key = qaWaterAnalysisKey.value
            result = restored
          } catch {
            if (id !== requestId || key !== qaWaterAnalysisKey.value) return
            editError.value = 'Saved water layout was not restored. Showing automatic analysis.'
          }
        }
        openedWaterSlices.add(slice)
      }
      let restoredSelection: string | undefined
      if (!edit && fp && target && isExternalAirOperation(options.activeOperation.value)) {
        const record = readAirSnapshot(fp)
        if (record.state === 'ready') {
          const restored: AirEdit = {sourceSlice:target, fingerprint:fp, placements:record.placements}
          try {
            const measured = await analyzeWaterPhantomView(viewId, 'single', requested, imageSrc, restored)
            if (id !== requestId || key !== qaWaterAnalysisKey.value) return
            if (!matchesLayout(measured,restored)) throw new Error('Saved geometry rejected')
            layouts.set(layoutKey(viewId,target.index),restored)
            result = measured
            restoredSelection = record.selected
          } catch {
            if (id !== requestId || key !== qaWaterAnalysisKey.value) return
            editError.value = 'Saved air layout was not restored. Showing automatic analysis.'
          }
        }
      }
      if (cache.size >= 64 && !cache.has(key)) cache.delete(cache.keys().next().value!)
      cache.set(key, result)
      qaWaterAnalysis.value = result
      if (restoredSelection !== undefined) {
        selectedId.value = restoredSelection
        diameter.value = airRows(result.metrics).find(r => r.id === restoredSelection)?.diameterMm ?? 20
      }
    } catch (error) {
      if (id === requestId && key === qaWaterAnalysisKey.value) {
        const detail = isAxiosError(error) ? error.response?.data?.detail : null
        const message = detail === 'Water phantom QA requires a calibrated HU CT series.' ||
          detail === 'The requested QA slice no longer matches this view.'
          ? detail : 'Water phantom QA analysis failed.'
        qaWaterAnalysis.value = { viewId, viewportKey: 'single', rois: [], status: 'error', message }
      }
    }
  }
  if (options.scope) watch(options.scope, clearQaWaterAnalysis, { flush: 'sync' })
  watch(qaWaterAnalysisKey, key => {
    dragging.value = armed.value = busy.value = false
    editError.value = ''
    const cached = cache.get(key)
    if (cached) {
      requestId++
      pending = null
      qaWaterAnalysis.value = cached
    } else void refreshQaWaterAnalysis(key)
  }, {immediate:true})

  function applyLayout(viewId: string, index: number, edit?: AirEdit) {
    const key = layoutKey(viewId, index)
    if (edit) layouts.set(key, edit)
    else layouts.delete(key)
    for (const [k, value] of cache) {
      if (value.viewId === viewId && value.sample?.index === index) cache.delete(k)
    }
  }

  async function replay(direction: 'undo' | 'redo') {
    const h = history.value, current = qaWaterAnalysis.value
    if (!(direction === 'undo' ? canUndo : canRedo).value || !h || !current?.viewId || !current.source) return
    const step = h.steps[direction === 'undo' ? h.cursor - 1 : h.cursor]
    const edit = direction === 'undo' ? step.before : step.after
    const target = step.after.sourceSlice
    const key = qaWaterAnalysisKey.value, id = ++requestId
    busy.value = true
    editError.value = ''
    try {
      let result: QaWaterAnalysis | undefined
      if (target.index === current.sample?.index) {
        if (!sameSlice(current.sample.sourceSlice, target)) throw new Error('Source changed')
        const { analyzeWaterPhantomView } = await import('../../qa/waterPhantomQa')
        result = await analyzeWaterPhantomView(current.viewId, 'single', ['air'], current.source, edit ?? {sourceSlice:target})
        if (id !== requestId || key !== qaWaterAnalysisKey.value) return
        // Reverting the first manual circle can legitimately restore an empty automatic result.
        const restoredEmpty = !edit && result.status === 'error' && !!step.emptyBaselineReason &&
          result.message === step.emptyBaselineReason
        if (!sameSlice(result.sample?.sourceSlice, target) || (!restoredEmpty &&
            (edit ? !matchesLayout(result,edit) : result.status !== 'ready' || !result.metrics?.air))) throw new Error('Replay failed')
      }
      applyLayout(current.viewId, target.index, edit)
      if (result) {
        cache.set(key, result)
        qaWaterAnalysis.value = result
        diameter.value = airRows(result.metrics).find(r => r.id === selectedId.value)?.diameterMm ?? 20
      }
      histories.set(current.viewId, {steps:h.steps, cursor:h.cursor + (direction === 'undo' ? -1 : 1)})
    } catch {
      if (id === requestId) editError.value = 'Air edit history could not be restored.'
    } finally {
      if (id === requestId) busy.value = false
    }
  }

  async function commitLayout(previous: QaWaterAnalysis, placements: AirEdit['placements'], select: string) {
    const target = previous.sample?.sourceSlice, source = previous.source
    if (!target || !previous.viewId || !source || !available.value || busy.value || previous !== qaWaterAnalysis.value) return
    armed.value = false
    busy.value = true
    editError.value = ''
    const id = ++requestId, key = qaWaterAnalysisKey.value
    const edit: AirEdit = { sourceSlice:target, fingerprint:previous.sample?.sourceFingerprint ?? undefined, placements }
    try {
      const { analyzeWaterPhantomView } = await import('../../qa/waterPhantomQa')
      const result = await analyzeWaterPhantomView(previous.viewId, 'single', ['air'], source, edit)
      if (id !== requestId || key !== qaWaterAnalysisKey.value) return
      if (!matchesLayout(result,edit)) {
        editError.value = result.message ?? 'Air placement failed.'
        return
      }
      if (!matchesLayout(previous,edit)) {
        const before = layouts.get(layoutKey(previous.viewId,target.index))
        const h = history.value
        const step: AirHistoryStep = {
          before:sameSlice(before?.sourceSlice,target) ? before : undefined, after:edit,
          emptyBaselineReason:previous.status === 'error' ? previous.message : undefined
        }
        const steps = [...(h?.steps.slice(0,h.cursor) ?? []), step].slice(-64)
        histories.set(previous.viewId,{steps,cursor:steps.length})
      }
      applyLayout(previous.viewId,target.index,edit)
      selectedId.value = select
      cache.set(key,result)
      qaWaterAnalysis.value = result
      diameter.value = airRows(result.metrics).find(r => r.id === selectedId.value)?.diameterMm ?? diameter.value
    } catch {
      if (id === requestId) editError.value = 'Air placement failed.'
    } finally {
      if (id === requestId) busy.value = false
    }
  }

  function arm(add: boolean) {
    if (!available.value || dragging.value || busy.value || !Number.isFinite(diameter.value) || diameter.value < 2 ||
        (add && airRows(qaWaterAnalysis.value?.metrics).length >= 32)) return
    adding = add
    editError.value = ''
    armed.value = true
  }

  const waterAvailable = computed(() => !!waterGeometry.value && qaWaterAnalysis.value?.status === 'ready' &&
    !!qaWaterAnalysis.value.sample?.sourceSlice && qaWaterAnalysis.value.source === options.activeTab.value?.imageSrc &&
    !!qaWaterAnalysis.value.viewId && activeSliceKey.value === layoutKey(qaWaterAnalysis.value.viewId,qaWaterAnalysis.value.sample.sourceSlice.index))
  const waterHistory = computed(() => waterHistories.get(activeSliceKey.value ?? ''))
  const waterIdle = computed(() => waterAvailable.value && !busy.value && !dragging.value)
  const waterFingerprint = computed(() => waterAvailable.value ? qaWaterAnalysis.value?.sample?.sourceFingerprint : null)
  const currentWaterSnapshot = computed(() => {
    const key = activeSliceKey.value
    const result = qaWaterAnalysis.value
    if (!key || !result || metrics.value.some(m => m !== 'air' && !result.metrics?.[m])) return null
    return captureWaterSnapshot(result,geometryBySlice.get(key),waterLayouts.get(key)?.waterPlacements ?? [],selectedWaterId.value)
  })
  const waterSnapshotState = computed(() => {
    void storageRevision.value
    if (!waterFingerprint.value) return 'unavailable' as const
    const item = readWaterSnapshot(waterFingerprint.value)
    if (item.state === 'absent') return 'none' as const
    if (item.state !== 'ready') return item.state
    return JSON.stringify(item.layout) === JSON.stringify(currentWaterSnapshot.value) ? 'saved' as const : 'modified' as const
  })
  const canSaveWater = computed(() => waterIdle.value && !!currentWaterSnapshot.value && ['none','modified'].includes(waterSnapshotState.value))
  const canForgetWater = computed(() => waterIdle.value && ['saved','modified','invalid'].includes(waterSnapshotState.value))
  const waterCanUndo = computed(() => waterIdle.value && (waterHistory.value?.cursor ?? 0) > 0)
  const waterCanRedo = computed(() => waterIdle.value && !!waterHistory.value && waterHistory.value.cursor+1 < waterHistory.value.states.length)

  async function measureWaterLayout(all: WaterCircle[], replayCursor?:number) {
      const previous = qaWaterAnalysis.value, target = previous?.sample?.sourceSlice, source = previous?.source
      if (!previous?.viewId || !source || !target || !waterAvailable.value || busy.value) return
      const slice = layoutKey(previous.viewId,target.index)
      if (slice !== activeSliceKey.value) return
      const requested = metrics.value
      const edit = {sourceSlice:target,waterPlacements:all.filter(p => activeWaterCircle(p.id,requested))}
      const key = qaWaterAnalysisKey.value, id = ++requestId
      busy.value = true
      editError.value = ''
      try {
        const {analyzeWaterPhantomView} = await import('../../qa/waterPhantomQa')
        const result = await analyzeWaterPhantomView(previous.viewId,'single',requested,source,edit,waterGeometry.value?.settings)
        if (id !== requestId || key !== qaWaterAnalysisKey.value) return
        if (!matchesWaterLayout(result,edit)) {
          editError.value = result.message ?? 'Water ROI edit was not applied.'
          return
        }
        const h = waterHistories.get(slice) ?? {states:[waterLayouts.get(slice)?.waterPlacements ?? []],cursor:0}
        if (replayCursor == null) {
          const states = [...h.states.slice(0,h.cursor+1),all].slice(-65)
          waterHistories.set(slice,{states,cursor:states.length-1})
        } else waterHistories.set(slice,{states:h.states,cursor:replayCursor})
        if (all.length) waterLayouts.set(slice,{sourceSlice:target,waterPlacements:all})
        else waterLayouts.delete(slice)
        for (const [k,v] of cache) if (v.viewId === previous.viewId && v.sample?.index === target.index) cache.delete(k)
        cache.set(key,result)
        qaWaterAnalysis.value = result
      } catch {
        if (id === requestId) editError.value = 'Water ROI edit was not applied.'
      } finally {
        if (id === requestId) busy.value = false
      }
  }

  async function replayWater(delta: 1 | -1) {
    const h = waterHistory.value
    if (!h || !(delta === 1 ? waterCanRedo : waterCanUndo).value) return
    const cursor = h.cursor + delta
    await measureWaterLayout(h.states[cursor],cursor)
  }
  const waterCircle = {available:waterAvailable, selectedId:selectedWaterId, diameter:ref(0), dragging, busy, error:editError,
    snapshotState:waterSnapshotState,canSave:canSaveWater,canForget:canForgetWater,
    save() {
      const slice = activeSliceKey.value, target = qaWaterAnalysis.value?.sample?.sourceSlice, layout = currentWaterSnapshot.value
      if (!canSaveWater.value || !waterFingerprint.value || !layout || !slice || !target) return
      try {
        writeWaterSnapshot(waterFingerprint.value,layout)
        waterLayouts.set(slice,{sourceSlice:target,waterPlacements:layout.placements})
        storageRevision.value++
        editError.value = ''
      } catch { editError.value = 'Water layout could not be saved on this device.' }
    },
    forget() {
      if (!canForgetWater.value || !waterFingerprint.value) return
      try {
        forgetWaterSnapshot(waterFingerprint.value)
        storageRevision.value++
        editError.value = ''
      } catch { editError.value = 'Saved water layout could not be removed.' }
    },
    canUndo:waterCanUndo, canRedo:waterCanRedo, undo:() => replayWater(-1), redo:() => replayWater(1),
    async place(source:string, center:readonly [number,number], diameterMm?:number, roiId?:string) {
      const previous = qaWaterAnalysis.value, target = previous?.sample?.sourceSlice
      const roi = previous?.rois.find(r => r.id === roiId && r.kind !== 'air')
      if (!roi || !target || previous?.source !== source || !dragging.value || diameterMm == null || selectedWaterId.value !== roiId) return
      const prior = waterLayouts.get(activeSliceKey.value ?? '')
      const saved = prior && sameSlice(prior.sourceSlice,target) ? prior.waterPlacements : []
      const circle:WaterCircle = {id:roi.id as WaterCircle['id'],center:[...center],diameterMm}
      await measureWaterLayout([...saved.filter(p => p.id !== roiId),circle])
    }}

  const airPlacement: AirPlacementControls = {
    available, armed, busy, dragging, diameter, error: editError, selectedId,
    canSave, canForget, snapshotState,
    save() {
      const fp = fingerprint.value, result = qaWaterAnalysis.value
      if (!canSave.value || !fp || !result) return
      try {
        writeAirSnapshot(fp,airLayout(result),selectedId.value)
        storageRevision.value++
        editError.value = ''
      } catch { editError.value = 'Air layout could not be saved on this device.' }
    },
    forget() {
      if (!canForget.value || !fingerprint.value) return
      try {
        forgetAirSnapshot(fingerprint.value)
        storageRevision.value++
        editError.value = ''
      } catch { editError.value = 'Saved air layout could not be removed.' }
    },
    canUndo, canRedo, undo: () => replay('undo'), redo: () => replay('redo'),
    begin: () => arm(false), add: () => arm(true), cancel() { armed.value = false },
    async copy() {
      const result = qaWaterAnalysis.value
      if (!result?.sample?.sourceSize || !historyEnabled.value) return
      const circles = airLayout(result)
      const source = circles.find(r => r.id === selectedId.value)
      if (!source || circles.length >= 32) return
      const copy = copyAirCircle(source,circles,result.sample.spacingXY,result.sample.sourceSize)
      await commitLayout(result,[...circles,copy],copy.id)
    },
    async remove() {
      const result = qaWaterAnalysis.value
      if (!result || !historyEnabled.value || !selectedId.value) return
      const remaining = airLayout(result).filter(r => r.id !== selectedId.value)
      await commitLayout(result,remaining,remaining[remaining.length-1]?.id ?? '')
    },
    async place(source,center,dragDiameter,roiId) {
      const result = qaWaterAnalysis.value
      if (!result || result.source !== source || !(dragDiameter == null ? armed.value : dragging.value)) return
      const current = airLayout(result)
      const append = !current.length || (dragDiameter == null && adding)
      const id = append ? nextAirId(current) : roiId ?? selectedId.value
      const circle = {id,center:[...center] as [number,number],diameterMm:dragDiameter ?? diameter.value}
      if (!append && !current.some(r => r.id === id)) return
      await commitLayout(result,append ? [...current,circle] : current.map(r => r.id === id ? circle : r),id)
    }
  }
  return { qaWaterAnalysis, qaWaterAnalysisKey, refreshQaWaterAnalysis, airPlacement, waterGeometry, waterCircle }
}
