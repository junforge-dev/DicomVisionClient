import type { ViewerTabItem } from '../../../types/viewer'
import { isClientSlicesEnabled } from '../../../rendering/slice/runtime'

export type ViewerExportFormat = 'png' | 'dicom' | 'dicom-sr' | 'dicom-gsps' | 'measurement-csv'

export function supportsExportOption(format: string, tab: ViewerTabItem | null | undefined, viewportKey: string): boolean {
  if (format === 'measurement-csv') return supportsMeasurementCsv(tab?.viewType)
  if (format !== 'dicom-sr' && format !== 'dicom-gsps') return true
  if (tab?.viewType !== 'MPR') return tab?.viewType !== '3D'
  if (format !== 'dicom-sr' || tab.mprMipConfig?.enabled ||
      (viewportKey !== 'mpr-ax' && viewportKey !== 'mpr-cor' && viewportKey !== 'mpr-sag')) return false
  const records = tab.viewportMeasurements?.[viewportKey]
  // Legacy SR can express closed freeform ROIs in LPS; other controls need the numeric snapshot.
  return Boolean(records?.length && (tab.viewportImages?.[viewportKey]?.startsWith('slice:') ||
    records.every(m => m.toolType === 'freeform' && (m.outlinePoints?.length ?? 0) >= 3)))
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
  return format === 'png' ? 'PNG' : 'DICOM'
}
