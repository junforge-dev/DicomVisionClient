import type { ViewerTabItem } from '../../../types/viewer'
import { getSliceViewport, isClientSlicesEnabled } from '../../../rendering/slice/runtime'
import { paneSource } from '../views/paneSource'
import { renderedFrameIdentity } from '../views/renderedImageUrlRegistry'
import { resolveViewIdForTabViewport, resolveViewportPetTarget } from '../views/viewerViewportTargets'

export type ViewerExportFormat = 'png' | 'dicom' | 'dicom-sr' | 'dicom-gsps' | 'measurement-csv'

type StructuredFormat = 'dicom-sr' | 'dicom-gsps'

export function supportsExportOption(format: string, tab: ViewerTabItem | null | undefined, viewportKey: string): boolean {
  if (format === 'measurement-csv') return supportsMeasurementCsv(tab?.viewType)
  if (format !== 'dicom-sr' && format !== 'dicom-gsps') return true
  if (!tab) return false
  const source = paneSource(tab, viewportKey)
  const viewId = resolveViewIdForTabViewport(tab, viewportKey)
  if (!source || !viewId) return false
  const view = getSliceViewport(viewId)
  if (source.startsWith('slice:')) {
    if (!view || view.source !== source || view.frame.header.metadata.supportsSourceGeometryExport !== true ||
        (view.requestedIndex != null && view.requestedIndex !== view.frame.header.metadata.slice_info?.current)) return false
  } else if (view || !renderedFrameIdentity(source, viewId)?.supportsSourceGeometryExport) return false
  return supportsStructuredPane(format, tab, viewportKey, Boolean(view))
}

// Check again at submission using the presented frame's capability. A prior
// toolbar selection may have been made for a different pane or server.
export function supportsStructuredPane(format: StructuredFormat, tab: ViewerTabItem, key: string, numeric: boolean): boolean {
  if (tab.viewType === 'PETCTFusion') {
    return numeric && format === 'dicom-sr' && (key === 'fusion-ct-ax' || key === 'fusion-pet-ax')
  }
  if (tab.viewType === 'MPR' || tab.viewType === '4D') {
    if (format !== 'dicom-sr' || tab.mprMipConfig?.enabled ||
        (key !== 'mpr-ax' && key !== 'mpr-cor' && key !== 'mpr-sag')) return false
    const records = tab.viewportMeasurements?.[key]
    return Boolean(records?.length && (numeric || records.every(m =>
      m.toolType === 'freeform' && (m.outlinePoints?.length ?? 0) >= 3)))
  }
  if (tab.viewType === 'Layout') {
    const slot = tab.layoutSlots?.find(s => s.id === key)
    if (slot?.viewType !== 'Stack' && slot?.viewType !== 'PET') return false
  } else if (tab.viewType === 'CompareStack') {
    if (key !== 'compare-a' && key !== 'compare-b') return false
  } else if (tab.viewType !== 'Stack' && tab.viewType !== 'PET') return false
  if (format === 'dicom-sr') return true
  if (!numeric) {
    const pane = resolveViewportPetTarget(tab, key)
    const preset = pane.layoutSlot ? pane.layoutSlot.pseudocolorPreset :
      pane.comparePaneKey ? tab.comparePseudocolorPresets?.[pane.comparePaneKey] : tab.pseudocolorPreset
    return !pane.isPet && (!preset || preset === 'bw')
  }
  const view = getSliceViewport(resolveViewIdForTabViewport(tab, key))
  if (!view || view.frame.layers.length !== 1) return false
  const layer = view.frame.layers[0].descriptor
  const rotation = view.display.transform.rotation
  return layer.channels === 1 && view.display.layers[layer.key]?.preset === 'bw' &&
    Math.abs(rotation - Math.round(rotation / 90) * 90) <= 1e-6
}

export function supportsMeasurementCsv(viewType?: string): boolean {
  return isClientSlicesEnabled() &&
    ['Stack','PET','MPR','CompareStack','Layout','PETCTFusion'].includes(viewType ?? '')
}

export function getViewerExportFileExtension(format: ViewerExportFormat): 'png' | 'dcm' | 'csv' {
  if (format === 'measurement-csv') return 'csv'
  return format === 'png' ? 'png' : 'dcm'
}

export function getViewerExportFormatLabel(format: ViewerExportFormat): string {
  if (format === 'measurement-csv') return 'CSV'
  if (format === 'dicom-sr') {
    return 'DICOM SR'
  }
  if (format === 'dicom-gsps') {
    return 'DICOM GSPS'
  }
  return format === 'png' ? 'PNG' : 'DICOM SC'
}
