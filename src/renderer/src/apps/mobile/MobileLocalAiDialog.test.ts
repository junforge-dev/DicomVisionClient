import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import MobileLocalAiDialog from './MobileLocalAiDialog.vue'
import LocalAiDialog from '../../components/workspace/segmentation/LocalAiDialog.vue'
import { LOCAL_AI_TARGET } from '../../composables/segmentation/useLocalAi'
import { ORGAN_MASKS } from '../../composables/segmentation/useOrganMasks'

it('uses the mobile workspace presented mask frame for archived report eligibility', () => {
  const target = {viewId:'ax', seriesId:'ct', phaseId:null, confirmed:true, editing:false}
  const source = {workspace_id:'w', series_id:'ct', phase_id:null, data_revision:'r'}
  const matchesReportFrame = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(null)
  const wrapper = mount(MobileLocalAiDialog, {props:{isOpen:false,editing:false},
    global:{provide:{[LOCAL_AI_TARGET as symbol]:ref(target), [ORGAN_MASKS as symbol]:{matchesReportFrame}},
      stubs:{LocalAiDialog:true}}})
  try {
    const verify = wrapper.getComponent(LocalAiDialog).props('matchesReportFrame')
    expect(verify?.(source,target)).toBe(true)
    expect(verify?.(source,target)).toBeNull()
    expect(matchesReportFrame).toHaveBeenCalledWith(source,target)
  } finally { wrapper.unmount() }
})
