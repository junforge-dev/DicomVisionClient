import { isVolumeDataVersion } from './presentedExportFrame'

// Legacy series can still be viewed. Marking and opening by index additionally
// require a verified version on the tab and a decoded, current, final tile.
export function matchesMontageSource(response: Response, version?: string, index?: number): boolean {
  if (version === undefined) return true
  return isVolumeDataVersion(version) &&
    response.headers.get('X-DicomVision-Data-Version') === version &&
    (index === undefined || response.headers.get('X-DicomVision-Slice-Index') === String(index))
}
