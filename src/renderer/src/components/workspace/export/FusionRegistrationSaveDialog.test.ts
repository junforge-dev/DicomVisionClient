import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import FusionRegistrationSaveDialog from './FusionRegistrationSaveDialog.vue'

function mountDialog(overrides: Partial<InstanceType<typeof FusionRegistrationSaveDialog>['$props']> = {}) {
  return mount(FusionRegistrationSaveDialog, {
    props: {
      isOpen: true,
      mode: 'newDicom',
      sourceSeriesDescription: 'PET FDG SUV',
      seriesDescription: 'PET FDG SUV_Reg',
      outputDirectory: 'D:\\test\\petct-fusion-ready',
      ...overrides
    },
    global: {
      stubs: {
        AppIcon: true,
        Teleport: true
      }
    }
  })
}

describe('FusionRegistrationSaveDialog', () => {
  it('keeps an unsupported save dialog readable and dismissible in English', async () => {
    const wrapper = mountDialog({ english: true, blocked: true, error: 'Update the server.' })
    expect(wrapper.text()).toContain('Save registration')
    expect(wrapper.text()).toContain('Registration file (.br)')
    expect(wrapper.get('[role=alert]').text()).toBe('Update the server.')
    for (const id of ['save-button', 'browse-button']) {
      expect(wrapper.get('[data-testid=' + id + ']').attributes('disabled')).toBeDefined()
    }
    await wrapper.get('[aria-label=Close]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('renders compact desktop save choices with source DICOM disabled and default path', async () => {
    const wrapper = mountDialog()

    const radios = wrapper.findAll<HTMLInputElement>('input[type="radio"]')
    expect(radios[0].element.disabled).toBe(true)
    expect(wrapper.text()).toContain('写入原始 DICOM')
    expect(wrapper.text()).toContain('当前安全策略不覆盖源文件')
    expect(wrapper.find<HTMLInputElement>('[data-testid="series-description-input"]').element.value).toBe('PET FDG SUV_Reg')
    expect(wrapper.find<HTMLInputElement>('[data-testid="output-directory-input"]').element.value).toBe('D:\\test\\petct-fusion-ready')

    await wrapper.find('[data-testid="browse-button"]').trigger('click')
    await wrapper.find('[data-testid="save-button"]').trigger('click')

    expect(wrapper.emitted('browse')).toHaveLength(1)
    expect(wrapper.emitted('save')).toHaveLength(1)
  })

  it('hides path controls and uses download copy in web mode', async () => {
    const wrapper = mountDialog({
      isWeb: true,
      outputDirectory: ''
    })

    expect(wrapper.find('[data-testid="output-directory-input"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="browse-button"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="open-folder-button"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('浏览器下载')
    await wrapper.find('[data-testid="save-button"]').trigger('click')
    expect(wrapper.emitted('save')).toHaveLength(1)
  })

  it('emits mode updates and enables opening the saved folder after success', async () => {
    const wrapper = mountDialog({
      canOpenFolder: true,
      savedDirectory: 'D:\\test\\petct-fusion-ready\\PET FDG SUV_Reg'
    })

    await wrapper.find<HTMLInputElement>('[data-testid="br-radio"]').setValue(true)
    await wrapper.find('[data-testid="open-folder-button"]').trigger('click')

    expect(wrapper.emitted('update:mode')).toEqual([['br']])
    expect(wrapper.emitted('openFolder')).toHaveLength(1)
    expect(wrapper.text()).toContain('已保存到 D:\\test\\petct-fusion-ready\\PET FDG SUV_Reg')
  })
})

describe('PET registration review', () => {
  it('rechecks without firing a download, and shows source units only for raw values', async () => {
    const wrapper = mountDialog({ english: true, blocked: true, canRetry: true })
    await wrapper.get('[data-testid=retry-registration]').trigger('click')
    expect(wrapper.emitted('retry')).toEqual([[]])
    expect(wrapper.emitted('save')).toBeUndefined()
    const reviewed = {
      translateRowMm: 0, translateColMm: 2, rotationDegrees: 0, petUnit: 'source',
      petWindowMin: 0, petWindowMax: 1234, sourceUnit: 'BQML'
    }
    await wrapper.setProps({ blocked: false, canRetry: false, reviewed })
    expect(wrapper.get('[data-testid=review-registration]').text()).toContain('PET Source (BQML) 0 – 1234')
    await wrapper.setProps({ english: false })
    expect(wrapper.get('[data-testid=review-registration]').text()).toContain('原始值 (BQML)')
    await wrapper.setProps({ reviewed: { ...reviewed, petUnit: 'SUVbw' } })
    expect(wrapper.get('[data-testid=review-registration]').text()).not.toContain('BQML')
  })

  it('identifies the displayed pose and requires explicit agreement before writing to the CT grid', async () => {
    const wrapper = mountDialog({ english: true, confirmGeometry: true, confirmed: false, reviewed: {
      translateRowMm: 1.25, translateColMm: -1, rotationDegrees: 5,
      petUnit: 'source', petWindowMin: 0, petWindowMax: 13.4064
    } })
    const review = wrapper.get('[data-testid=review-registration]')
    expect(review.text()).toContain('Row 1.25 mm · Column -1 mm · Rotation 5° · PET Source 0 – 13.4064')
    const save = wrapper.get('[data-testid=save-button]')
    expect(save.attributes('disabled')).toBeDefined()
    await review.get('input').setValue(true)
    expect(wrapper.emitted('update:confirmed')).toEqual([[true]])
    await wrapper.setProps({ confirmed: true })
    expect(wrapper.props('confirmed')).toBe(true)
    expect(wrapper.get('[data-testid=save-button]').attributes('disabled')).toBeUndefined()
  })
  it.each(['geometry', 'unit', 'upgrade'] as const)('distinguishes a %s failure from a blocked save', async deriveBlock => {
    const wrapper = mountDialog({ english: true, mode: 'br', deriveBlock })
    expect(wrapper.get('[data-testid=new-dicom-radio]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid=save-button]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid=derivation-hint]').text()).toContain('.br')
    await wrapper.setProps({ english: false })
    expect(wrapper.get('[data-testid=derivation-hint]').text()).toContain('DICOM')
  })
})
