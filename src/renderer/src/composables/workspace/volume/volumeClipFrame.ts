import { getPresentedFrameIdentity } from '../../../rendering/presentedExportFrame'
import type { MeasurementDraftPoint, ViewerTabItem, VolumeClipMode } from '../../../types/viewer'

export interface ClipOrigin {
  tabKey: string
  viewportKey: string
  viewId: string
  frameId: string
  dataVersion: string
  token?: string
}

export interface ClipStroke {
  viewportKey: string
  mode: VolumeClipMode
  points: MeasurementDraftPoint[]
  origin: ClipOrigin | null
}

// A slot can be repurposed while its old image is still visible. Do not
// substitute another layout slot or the latest unpainted transport metadata.
export function clipOrigin(tab: ViewerTabItem | null, viewportKey: string): ClipOrigin | null {
  if (!tab) return null
  const source = tab.viewType === 'Layout' ? tab.layoutSlots?.find(slot => slot.id === viewportKey) : tab
  if (!source?.viewId) return null
  const frame = getPresentedFrameIdentity(source.viewId, viewportKey)
  if (frame?.mode !== 'remote' || !frame.frameId || !frame.dataVersion) return null
  return {
    tabKey: tab.key, viewportKey, viewId: source.viewId, frameId: frame.frameId,
    dataVersion: frame.dataVersion, token: frame.volumeClipToken
  }
}

export function checkedClipToken(start: ClipOrigin | null, current: ClipOrigin | null): string | null {
  return start && current && start.tabKey === current.tabKey && start.viewportKey === current.viewportKey &&
    start.viewId === current.viewId && start.frameId === current.frameId && start.dataVersion === current.dataVersion &&
    start.token && /^[0-9a-f]{64}$/.test(start.token) && start.token === current.token ? start.token : null
}
