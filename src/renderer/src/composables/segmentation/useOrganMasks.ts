import { computed, onScopeDispose, ref, shallowRef, watch, type InjectionKey, type Ref } from 'vue'
import type { MaskMetadata, MaskDescriptorResponse, MaskSliceRequest, MaskStyleRequest } from '@shared/generated/backendApi'
import { organMaskApi, localAiReason, type OrganMaskApi } from '../../services/localAi'
import { acceptMaskFrame, ByteCache, decodeMaskFrame, LatestMaskQueue, sourceIdentity, type MaskFrame, type PresentedMaskPlane } from '../../rendering/segmentation/maskFrames'
import type { LocalAiTarget } from './useLocalAi'

export type OrganMasks = ReturnType<typeof useOrganMasks>
export const ORGAN_MASKS: InjectionKey<OrganMasks> = Symbol('organ-masks')
const planeKey = (p: PresentedMaskPlane): string => JSON.stringify([p.seriesId, p.viewId, p.reference])
const frameBytes = (f: MaskFrame): number => f.layers.reduce((n, l) => n + l.pixels.byteLength, 0)

export function useOrganMasks(target: Readonly<Ref<LocalAiTarget | null>>, api: OrganMaskApi = organMaskApi) {
  const collection = shallowRef<MaskDescriptorResponse | null>(null)
  const selectedId = ref<string | null>(null)
  const mode = ref<'fill' | 'outline'>('fill')
  const opacity = ref(.35)
  const error = ref<string | null>(null)
  const working = ref(false)
  const version = ref(0)
  const planes = new Map<string, PresentedMaskPlane>()
  const cache = new ByteCache<MaskFrame>(32 * 1024 * 1024, 6, frameBytes)
  const composites = new ByteCache<HTMLCanvasElement>(32 * 1024 * 1024, 6, c => c.width * c.height * 4)
  const queue = new LatestMaskQueue(2, 6)
  let generation = 0, sourceGeneration = 0, styleGeneration = 0, disposed = false
  let bootstrap: Promise<MaskDescriptorResponse | null> | null = null
  const identity = computed(() => JSON.stringify([api.scope(), target.value?.seriesId, target.value?.phaseId]))
  const masks = computed(() => collection.value?.masks ?? [])
  const current = (p: PresentedMaskPlane): boolean => !disposed && target.value?.confirmed === true &&
    target.value.seriesId === p.seriesId && planeKey(planes.get(p.viewId) ?? p) === planeKey(p) && planes.has(p.viewId)
  const cacheKey = (p: PresentedMaskPlane): string => JSON.stringify([collection.value && sourceIdentity(collection.value.source_key), p.reference.sampleId])
  function frameFor(viewId: string): MaskFrame | null {
    void version.value
    const p = planes.get(viewId), c = collection.value
    if (!p || !c || !current(p)) return null
    const f = cache.get(cacheKey(p))
    return f && acceptMaskFrame({ sourceIdentity: sourceIdentity(c.source_key), frameId: p.reference.frameId,
      geometryRevision: p.reference.geometryRevision, collectionRevision: c.collection_revision }, f) &&
      f.sampleId === p.reference.sampleId && f.layers.every(l => c.masks.some(m => m.id === l.id && m.revision === l.revision)) ? f : null
  }
  const canEdit = computed(() => !working.value && !target.value?.editing && !!target.value && !!frameFor(target.value.viewId))

  async function ensureCollection(p: PresentedMaskPlane, g: number): Promise<MaskDescriptorResponse | null> {
    if (collection.value && collection.value.mask_epoch >= p.reference.maskEpoch) return collection.value
    if (bootstrap) return bootstrap
    const promise = (async () => {
      const c = await api.descriptor(p.viewId, p.reference)
      if (g !== generation || !current(p)) return null
      if (c.source_key.series_id !== p.seriesId || c.frame_id !== p.reference.frameId || c.confirmation_id !== p.reference.confirmationId ||
        c.sample_id !== p.reference.sampleId || c.geometry_revision !== p.reference.geometryRevision) throw new Error('source-not-current')
      if (collection.value && (sourceIdentity(collection.value.source_key) !== sourceIdentity(c.source_key) || collection.value.collection_revision !== c.collection_revision)) cache.clear()
      collection.value = c
      if (!c.masks.some(m => m.id === selectedId.value)) selectedId.value = c.masks[0]?.id ?? null
      return c
    })().catch(e => {
      // A rejected descriptor belongs to its initiating plane, not every shared waiter.
      if (g !== generation || !current(p)) return null
      throw e
    })
    bootstrap = promise
    try { return await promise } finally { if (bootstrap === promise) bootstrap = null }
  }
  const requestFor = (p: PresentedMaskPlane, c: MaskDescriptorResponse): MaskSliceRequest => ({
    view_id: p.viewId, confirmation_id: p.reference.confirmationId, frame_id: p.reference.frameId,
    expected_geometry_revision: p.reference.geometryRevision, expected_source_revision: c.source_key.data_revision,
    expected_collection_revision: c.collection_revision
  })
  function schedule(p: PresentedMaskPlane): void {
    const g = generation, scope = api.scope(), authority = api.authority.value
    queue.submit(p.viewId, async () => {
      const valid = (): boolean => g === generation && scope === api.scope() && authority === api.authority.value && current(p)
      if (!valid()) return
      try {
        const c = await ensureCollection(p, g)
        if (!valid()) return
        // Another plane can invalidate the shared bootstrap while this one stays current.
        if (!c) { schedule(p); return }
        const cached = cache.get(cacheKey(p))
        if (cached && cached.sourceIdentity === sourceIdentity(c.source_key) && cached.collectionRevision === c.collection_revision &&
          cached.geometryRevision === p.reference.geometryRevision && cached.maskEpoch === p.reference.maskEpoch) {
          cache.set(cacheKey(p), { ...cached, frameId: p.reference.frameId }); version.value++; return
        }
        const r = await api.sample(requestFor(p, c))
        if (!valid() || c !== collection.value) return
        const f = decodeMaskFrame(r)
        if (!acceptMaskFrame({ sourceIdentity: sourceIdentity(c.source_key), frameId: p.reference.frameId,
          geometryRevision: p.reference.geometryRevision, collectionRevision: c.collection_revision }, f) ||
          r.confirmation_id !== p.reference.confirmationId || f.sampleId !== p.reference.sampleId ||
          f.layers.length !== c.masks.length || !f.layers.every(l => c.masks.some(m => m.id === l.id && m.revision === l.revision))) throw new Error('mask-not-current')
        cache.set(cacheKey(p), f); error.value = null; version.value++
      } catch (e) {
        if (valid()) { error.value = localAiReason(e); version.value++ }
      }
    })
  }
  function present(p: PresentedMaskPlane | null, viewId?: string): void {
    const id = p?.viewId ?? viewId
    if (!id) return
    if (!p) { planes.delete(id); queue.cancel(id); version.value++; return }
    const previous = planes.get(id)
    planes.set(id, p)
    if (planes.size > 6) { const oldest = planes.keys().next().value!; planes.delete(oldest); queue.cancel(oldest) }
    version.value++
    if (current(p) && (!previous || planeKey(previous) !== planeKey(p))) schedule(p)
  }
  function reload(): void {
    generation++; bootstrap = null; collection.value = null; cache.clear(); composites.clear(); queue.clear(); error.value = null; version.value++
    for (const p of planes.values()) if (current(p)) schedule(p)
  }
  function refresh(): void {
    styleGeneration++; working.value = false; reload()
  }
  async function style(id: string, patch: Pick<MaskStyleRequest, 'label' | 'color' | 'visible'>): Promise<void> {
    const c = collection.value, p = target.value && planes.get(target.value.viewId)
    const mask = c?.masks.find(m => m.id === id)
    if (!canEdit.value || !c || !p || !mask) return
    const g = generation, scope = api.scope(), authority = api.authority.value
    const sourceG = sourceGeneration, operation = ++styleGeneration
    working.value = true; error.value = null
    try {
      const r = await api.style({ ...requestFor(p, c), mask_ids: null, source_key: c.source_key, idempotency_key: crypto.randomUUID(),
        mask_id: id, expected_mask_revision: mask.revision, ...patch })
      // Style receipts belong to the protected collection, not the plane that submitted them.
      if (disposed || sourceG !== sourceGeneration || scope !== api.scope() || authority !== api.authority.value) return
      if (g !== generation) {
        // Refresh may have sampled before this commit. Requery without trusting stale receipt pixels.
        if (!collection.value || sourceIdentity(collection.value.source_key) === sourceIdentity(c.source_key)) reload()
        return
      }
      if (collection.value !== c) return
      if (sourceIdentity(r.source_key) !== sourceIdentity(c.source_key) || r.collection_revision < c.collection_revision ||
        r.mask_ids.some(changed => changed !== id) || r.masks.some(changed => changed.id !== id)) throw new Error('mask-not-current')
      const metadata: MaskMetadata[] = c.masks.map(m => r.masks.find(next => next.id === m.id) ?? m)
      // Only this exact protected style receipt certifies that these binary pixels did not change.
      for (const key of cache.keys()) {
        const f = cache.get(key)!
        if (f.sourceIdentity !== sourceIdentity(c.source_key) || f.collectionRevision !== c.collection_revision) continue
        cache.set(key, { ...f, collectionRevision: r.collection_revision, maskEpoch: r.mask_epoch,
          layers: f.layers.map(l => ({ ...l, revision: metadata.find(m => m.id === l.id)!.revision })) })
      }
      collection.value = { ...c, masks: metadata, collection_revision: r.collection_revision, mask_epoch: r.mask_epoch }
      version.value++
      // Requeue missing planes once; in-flight samples still belong to the previous collection.
      for (const plane of planes.values()) if (current(plane) && !frameFor(plane.viewId)) schedule(plane)
    } catch (e) {
      if (g === generation) { error.value = localAiReason(e); version.value++ }
    } finally { if (operation === styleGeneration) working.value = false }
  }
  watch(identity, () => { sourceGeneration++; planes.clear(); selectedId.value = null; working.value = false; refresh() }, { flush: 'sync' })
  watch(() => target.value?.confirmed, confirmed => {
    version.value++
    if (confirmed) for (const p of planes.values()) if (current(p)) schedule(p)
  }, { flush: 'sync' })
  watch(api.authority, () => { working.value = false; refresh() }, { flush: 'sync' })
  onScopeDispose(() => { disposed = true; generation++; queue.clear(); planes.clear(); cache.clear(); composites.clear(); collection.value = null })
  return { masks, selectedId, mode, opacity, error, working, canEdit, version, composites, present, frameFor, refresh, style, idle: () => queue.idle() }
}
