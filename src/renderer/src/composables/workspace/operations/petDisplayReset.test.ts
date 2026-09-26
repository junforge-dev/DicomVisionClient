import { describe, expect, it } from 'vitest'
import { createDefaultPetInfo } from '../views/viewerWorkspaceTabs'
import { petDisplayReset } from './petDisplayReset'

describe('PET display reset', () => {
  it('uses the preferred unit auto range instead of the previous unit range', () => {
    const info = { ...createDefaultPetInfo('pet'), petUnit: 'kBqml', autoWindowMin: 0, autoWindowMax: 233,
      unitOptions: [
        { unit: 'kBqml', label: 'kBq/ml', available: true, autoWindowMin: 0, autoWindowMax: 233 },
        { unit: 'SUVbw', label: 'g/ml', available: true, autoWindowMin: 0, autoWindowMax: .63 }
      ] }
    expect(petDisplayReset(info)).toEqual({ petUnit: 'SUVbw', petWindowMin: 0, petWindowMax: .63 })
  })
  it('keeps same-unit suggestions for older servers without per-unit ranges', () => {
    const info = { ...createDefaultPetInfo('pet'), petUnit: 'source', autoWindowMin: 0, autoWindowMax: 1234,
      unitOptions: [{ unit: 'source', label: 'Source', available: true }, { unit: 'SUVbw', label: 'SUV', available: false }] }
    expect(petDisplayReset(info).petWindowMax).toBe(1234)
    expect(petDisplayReset(info).petUnit).toBe('source')
  })
})
