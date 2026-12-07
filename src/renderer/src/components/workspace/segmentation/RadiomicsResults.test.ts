import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import type { RadiomicsReport } from '@shared/generated/backendApi'
import RadiomicsResults from './RadiomicsResults.vue'
import { saveExportedFile } from '../../../platform/exporting'
vi.mock('../../../platform/exporting', () => ({ saveExportedFile: vi.fn() }))
vi.mock('../../../composables/ui/useUiPreferences', () => ({ useUiPreferences: () => ({ exportPreference: { value: {} } }) }))

it('groups features and exports unrounded values with source and mask provenance', async () => {
  const report: RadiomicsReport = { source_key: {workspace_id:'w',series_id:'=cmd',phase_id:null,data_revision:'r'},
    source_fingerprint:'source', mask_id:'mask',mask_revision:2,voxel_count:8,mask_offset_zyx:[0,0,0],
    mask_shape_zyx:[2,2,2], mask_sha256:'hash', ijk_to_lps:[],run_id:'unique',preset:'CT-native-25HU-v1',
    versions:{PyRadiomics:'3.0.1'}, features:[{group:'firstorder', name:'Mean', unit:'HU', value:-12.123456789}] }
  const w = mount(RadiomicsResults, { props: { report, zh:true } })
  try {
    expect(w.get('caption').text()).toContain('8 体素')
    expect(w.text()).toContain('一阶统计')
    expect(w.text()).toContain('-12.1235')
    await w.get('button').trigger('click')
    const data = new TextDecoder().decode(vi.mocked(saveExportedFile).mock.calls[0][0].data)
    expect(data).toContain('firstorder,Mean,-12.123456789,HU,CT-native-25HU-v1,unique,w,\'=cmd,')
    expect(data).toContain('mask,2,hash,8')
  } finally { w.unmount() }
})
