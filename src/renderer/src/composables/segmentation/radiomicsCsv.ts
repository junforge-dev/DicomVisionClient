import type { RadiomicsReport } from '@shared/generated/backendApi'
import { csvCell } from '../../rendering/slice/measurementCsv'

export function radiomicsCsv(r: RadiomicsReport): Uint8Array {
  const context = {
    preset: r.preset, run_id: r.run_id, ...r.source_key, source_fingerprint: r.source_fingerprint,
    mask_id: r.mask_id, mask_revision: r.mask_revision, mask_sha256: r.mask_sha256, voxel_count: r.voxel_count,
    mask_offset_zyx: JSON.stringify(r.mask_offset_zyx), mask_shape_zyx: JSON.stringify(r.mask_shape_zyx),
    ijk_to_lps: JSON.stringify(r.ijk_to_lps), versions: JSON.stringify(r.versions)
  }
  const rows = r.features.map(f => [f.group, f.name, f.value, f.unit, ...Object.values(context)].map(csvCell).join(','))
  return new TextEncoder().encode('\uFEFF' + [['group', 'feature', 'value', 'unit', ...Object.keys(context)].join(','), ...rows].join('\r\n') + '\r\n')
}
