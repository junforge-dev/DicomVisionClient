import type {
  CompareStackPaneKey,
  MprViewportKey,
  ViewerLayoutSlot,
  ViewerLayoutTemplate,
  ViewerTabItem
} from '../../../types/viewer'

export interface LayoutImageClone {
  imageSrc: string | null
  ownsImageSrc: boolean
}

export type CloneLayoutImageSrc = (imageSrc: string | null | undefined) => Promise<LayoutImageClone>

const MPR_LAYOUT_VIEWPORT_KEYS: MprViewportKey[] = ['mpr-ax', 'mpr-cor', 'mpr-sag']
const COMPARE_LAYOUT_PANE_KEYS: CompareStackPaneKey[] = ['compare-a', 'compare-b']
const SEED_SLOT_GEOMETRY = {
  row: 0,
  column: 0,
  rowSpan: 1,
  columnSpan: 1
} as const

export function getOwnedLayoutSlotImageSrcs(slots: ViewerLayoutSlot[] | null | undefined): string[] {
  return (slots ?? [])
    .filter((slot) => slot.ownsImageSrc && Boolean(slot.imageSrc))
    .map((slot) => slot.imageSrc!)
}

function mergeLayoutSlot(baseSlot: ViewerLayoutSlot, seedSlot: ViewerLayoutSlot): ViewerLayoutSlot {
  return {
    ...baseSlot,
    ...seedSlot,
    id: baseSlot.id,
    row: baseSlot.row,
    column: baseSlot.column,
    rowSpan: baseSlot.rowSpan,
    columnSpan: baseSlot.columnSpan
  }
}

function prioritizeSeedSlots(seedSlots: ViewerLayoutSlot[], preferredViewportKey?: string | null): ViewerLayoutSlot[] {
  if (!preferredViewportKey) {
    return seedSlots
  }

  const preferredIndex = seedSlots.findIndex(
    (slot) => slot.id === preferredViewportKey || slot.viewportKey === preferredViewportKey
  )
  if (preferredIndex <= 0) {
    return seedSlots
  }

  const preferredSlot = seedSlots[preferredIndex]
  return [
    preferredSlot,
    ...seedSlots.slice(0, preferredIndex),
    ...seedSlots.slice(preferredIndex + 1)
  ]
}

function createSeedSlot(overrides: Omit<ViewerLayoutSlot, 'row' | 'column' | 'rowSpan' | 'columnSpan'>): ViewerLayoutSlot {
  return {
    ...SEED_SLOT_GEOMETRY,
    ...overrides
  }
}

function createLayoutSeedSlots(tab: ViewerTabItem | null): ViewerLayoutSlot[] {
  if (!tab) return []
  if (tab.viewType === 'Layout') return tab.layoutSlots ?? []
  if (tab.viewType === 'CompareStack') {
    return COMPARE_LAYOUT_PANE_KEYS.map(paneKey => {
      const modality = String(tab.compareSeriesModalities?.[paneKey] ?? '').trim().toUpperCase()
      return createSeedSlot({
        id: `seed-${paneKey}`,
        seriesId: tab.compareSeriesIds?.[paneKey] ?? null,
        seriesModality: modality,
        seriesTitle: tab.compareSeriesTitles?.[paneKey] ?? null,
        viewType: modality === 'PT' || modality === 'PET' ? 'PET' : 'Stack',
        sourceViewType: 'CompareStack',
        viewportKey: paneKey,
        viewId: tab.compareViewIds?.[paneKey] ?? null,
        imageSrc: tab.compareImages?.[paneKey],
        sliceLabel: tab.compareSliceLabels?.[paneKey] ?? '',
        windowLabel: tab.compareWindowLabels?.[paneKey] ?? '',
        petInfo: tab.comparePetInfos?.[paneKey] ?? null,
        pseudocolorPreset: tab.comparePseudocolorPresets?.[paneKey] ?? null,
        initialWindowInfo: tab.compareInitialWindowInfos?.[paneKey] ?? null,
        currentWindowInfo: tab.compareCurrentWindowInfos?.[paneKey] ?? tab.compareInitialWindowInfos?.[paneKey] ?? null
      })
    })
  }
  if (tab.viewType === 'MPR' || tab.viewType === '4D') {
    return MPR_LAYOUT_VIEWPORT_KEYS.map(viewportKey => createSeedSlot({
      id: `seed-${viewportKey}`,
      seriesId: tab.seriesId,
      seriesTitle: tab.seriesTitle,
      viewType: tab.viewType,
      sourceViewType: tab.viewType,
      viewportKey,
      viewId: tab.viewportViewIds?.[viewportKey] ?? null,
      imageSrc: tab.viewportImages?.[viewportKey],
      sliceLabel: tab.viewportSliceLabels?.[viewportKey] ?? '',
      windowLabel: tab.windowLabel,
      initialWindowInfo: tab.viewportInitialWindowInfos?.[viewportKey] ?? null,
      currentWindowInfo: tab.viewportCurrentWindowInfos?.[viewportKey] ?? tab.viewportInitialWindowInfos?.[viewportKey] ?? null
    }))
  }
  if (tab.viewType === 'Stack' || tab.viewType === 'PET' || tab.viewType === '3D') {
    return [createSeedSlot({
      id: 'seed-stack',
      seriesModality: tab.seriesModality,
      ...(tab.viewType === '3D' ? {
        volumeRenderConfig: tab.volumeRenderConfig,
        volumeValueUnit: tab.volumeValueUnit,
        volumeRenderOptions: tab.volumeRenderOptions,
        surfaceRenderConfig: tab.surfaceRenderConfig,
        volumePreset: tab.volumePreset,
        render3dMode: tab.render3dMode
      } : {}),
      seriesId: tab.seriesId,
      seriesTitle: tab.seriesTitle,
      viewType: tab.viewType,
      sourceViewType: tab.viewType,
      viewportKey: tab.viewType === '3D' ? 'volume' : 'single',
      viewId: tab.viewId,
      imageSrc: tab.imageSrc,
      sliceLabel: tab.sliceLabel,
      windowLabel: tab.windowLabel,
      initialWindowInfo: tab.initialWindowInfo ?? null,
      currentWindowInfo: tab.currentWindowInfo ?? tab.initialWindowInfo ?? null,
      cornerInfo: tab.cornerInfo,
      orientation: tab.orientation,
      scaleBar: tab.scaleBar ?? null,
      petInfo: tab.petInfo ?? null,
      pseudocolorPreset: tab.pseudocolorPreset,
      transformState: tab.transformState
    })]
  }
  return []
}

// Grid positions can be reused by a different series or moved when the layout shrinks.
// Only a retained backend view keeps its projected drawings.
export function transferLayoutDrawings(
  tab: ViewerTabItem,
  slots: ViewerLayoutSlot[]
): Pick<ViewerTabItem, 'viewportAnnotations' | 'viewportMeasurements' | 'mtfState'> {
  const sources = new Map(createLayoutSeedSlots(tab).map(slot => [slot.viewId, slot]))
  const destinations = new Map<string, string>()
  const viewportAnnotations: NonNullable<ViewerTabItem['viewportAnnotations']> = {}
  const viewportMeasurements: NonNullable<ViewerTabItem['viewportMeasurements']> = {}
  const single = tab.viewType === 'Stack' || tab.viewType === 'PET'
  for (const slot of slots) {
    if (!slot.viewId) continue
    const source = sources.get(slot.viewId)
    const key = tab.viewType === 'Layout' ? source?.id : source?.viewportKey
    if (!key || source?.seriesId !== slot.seriesId) {
      viewportAnnotations[slot.id] = []
      viewportMeasurements[slot.id] = []
      continue
    }
    destinations.set(key, slot.id)
    viewportAnnotations[slot.id] = (single ? tab.annotations : tab.viewportAnnotations?.[key]) ?? []
    viewportMeasurements[slot.id] = (single ? tab.measurements : tab.viewportMeasurements?.[key]) ?? []
  }

  const items = tab.mtfState?.items.flatMap(item => {
    const viewportKey = destinations.get(item.viewportKey)
    return viewportKey ? [{ ...item, viewportKey }] : []
  })
  const selected = tab.mtfState?.selectedMtfId
  return {
    viewportAnnotations,
    viewportMeasurements,
    mtfState: items
      ? { items, selectedMtfId: items.some(item => item.mtfId === selected) ? selected : null }
      : tab.mtfState
  }
}

export async function createSeededLayoutSlots(
  template: ViewerLayoutTemplate,
  sourceTab: ViewerTabItem | null,
  cloneImageSrc: CloneLayoutImageSrc,
  preferredViewportKey?: string | null
): Promise<ViewerLayoutSlot[]> {
  const baseSlots = template.slots.map((slot) => ({ ...slot }))
  const rawSeedSlots = createLayoutSeedSlots(sourceTab)
  const seedSlots =
    baseSlots.length < rawSeedSlots.length
      ? prioritizeSeedSlots(rawSeedSlots, preferredViewportKey)
      : rawSeedSlots
  await Promise.all(seedSlots.slice(0, baseSlots.length).map(async (slot, index) => {
    const preview = await cloneImageSrc(slot.imageSrc)
    baseSlots[index] = mergeLayoutSlot(baseSlots[index]!, { ...slot, ...preview })
  }))
  return baseSlots
}
