import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import type { PetInfo } from '../../../types/viewer'
import PetIntensityRange from './PetIntensityRange.vue'

function editor() {
  const info = {
    seriesId: 'one', supportsPetWindowCheck: true, petUnit: 'SUVbw', petUnitLabel: 'SUVbw',
    petWindowMin: -3, petWindowMax: 17, autoWindowMin: -3, autoWindowMax: 17,
    unitOptions: [{ unit: 'SUVbw', available: true, label: 'SUVbw' }, { unit: 'source', available: true, label: 'CNTS' }]
  } as PetInfo
  return mount(PetIntensityRange, { props: { info, owner: 'one', zh: false, mobile: true } })
}
describe('standalone PET range', () => {
  it('does not send a partial interval when focus crosses fields or the interval is invalid', async () => {
    const vm = editor()
    const high = vm.get<HTMLInputElement>('[data-testid="pet-range-high"]')
    const low = vm.get('[data-testid="pet-range-low"]')
    await low.setValue('−10,25')
    await low.trigger('blur')
    for (const value of ['', '-', '12SUV', '-20']) {
      await high.setValue(value)
      await high.trigger('keydown.enter')
    }
    expect(vm.emitted('select')).toBeUndefined()
    await high.setValue('-5.25')
    await high.trigger('keydown.enter')
    expect(vm.emitted('select')).toEqual([['petWindow:-10.25:-5.25']])
  })
  it('does not replay a draft on a changed view, unit or late response', async () => {
    const vm = editor()
    const low = () => vm.get<HTMLInputElement>('[data-testid="pet-range-low"]')
    for (const update of [{ owner: 'two' }, { info: { ...vm.props().info, petUnit: 'source' } }, { busy: true }]) {
      await low().setValue('3.5')
      await vm.setProps(update)
      expect(low().element.value).toEqual('-3')
      await low().trigger('keydown.enter')
    }
    expect(vm.emitted('select')).toBeUndefined()
  })
  it.each(['auto', 'apply', 'unit'])('accepts a single %s request across a repaint only after its pixels arrive', async action => {
    const vm = editor()
    await vm.get('[data-testid="pet-range-low"]').setValue('-8')
    const control = vm.get<HTMLButtonElement>(`[data-testid="pet-range-${action}"]`)
    await control.trigger('pointerdown')
    await vm.setProps({ presentation: 'refreshing' })
    expect(control.element.disabled).toBe(false)
    if (action === 'unit') await control.setValue('source')
    else await control.trigger('click')
    expect(vm.emitted('select')).toBeUndefined()
    expect(control.element.disabled).toBe(true)
    await vm.setProps({ presentation: 'ready' })
    const value = action === 'auto' ? 'petWindow:auto' : action === 'unit' ? 'petUnit:source' : 'petWindow:-8:17'
    expect(vm.emitted('select')).toEqual([[value]])
    await vm.setProps({ presentation: 'refreshing' })
    await vm.setProps({ presentation: 'ready' })
    expect(vm.emitted('select')).toEqual([[value]])
    vm.unmount()
  })
  it.each(['owner', 'unit', 'bounds', 'auto', 'busy', 'unavailable', 'close', 'timeout'])(
    'does not revive a delayed range after a change to %s', async change => {
      vi.useFakeTimers()
      const vm = editor()
      try {
        const info = vm.props().info
        await vm.setProps({ presentation: 'refreshing' })
        await vm.get('[data-testid="pet-range-auto"]').trigger('click')
        expect(vm.emitted('select')).toBeUndefined()
        if (change === 'close') { vm.unmount(); vi.runAllTimers(); return }
        if (change === 'timeout') {
          await vi.advanceTimersByTimeAsync(3001)
          expect(vm.get('[role="status"]').text()).toMatch(/retry/i)
        } else if (change === 'owner') await vm.setProps({ owner: 'two' })
        else if (change === 'unit') await vm.setProps({ info: { ...info, petUnit: 'source' } })
        else if (change === 'bounds') await vm.setProps({ info: { ...info, petWindowMin: -7 } })
        else if (change === 'auto') await vm.setProps({ info: { ...info, autoWindowMax: 22 } })
        else if (change === 'busy') await vm.setProps({ busy: true })
        else await vm.setProps({ presentation: 'blocked' })
        await vm.setProps({ owner: 'one', info, busy: false, presentation: 'ready' })
        expect(vm.emitted('select')).toBeUndefined()
        vm.unmount()
      } finally {
        vi.useRealTimers()
      }
    }
  )
  it('keeps the selected unit until the mapped image arrives, and resets only this range', async () => {
    const vm = editor()
    const select = vm.get<HTMLSelectElement>('[data-testid="pet-range-unit"]')
    await select.setValue('source')
    expect(select.element.value).toBe('SUVbw')
    expect(vm.emitted('select')).toEqual([['petUnit:source']])
    await vm.get('[data-testid="pet-range-auto"]').trigger('click')
    expect(vm.emitted('select')?.at(-1)).toEqual(['petWindow:auto'])
  })
})
