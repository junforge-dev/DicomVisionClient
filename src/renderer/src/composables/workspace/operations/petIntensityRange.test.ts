import { describe, expect, it } from 'vitest'
import { petIntensityText, petRangeRequest, petAutoRange } from './petIntensityRange'
import type { PetInfo } from '../../../types/viewer'

describe('standalone PET range input', () => {
  it.each(['', '1', '1:', ':2', '1:1', '5:3', '0:1e-9', '1:2e600', '0x10:100', '0:6xx', '0:1:2', '1:1e'])(
    'keeps incomplete or invalid entry %s out of the wire', text => expect(petRangeRequest(text)).toBeUndefined()
  )
  it('accepts signed and localized values without a zero clamp', () => {
    expect(petRangeRequest('petWindow:−3,5:-2.5')).toEqual({ petWindowMin: -3.5, petWindowMax: -2.5 })
    expect(petRangeRequest('0:1e-6')).toEqual({ petWindowMin: 0, petWindowMax: 1e-6 })
    expect(petIntensityText(.0000002)).not.toBe('0')
  })
  it('restores even a narrow automatic range in the current unit only', () => {
    expect(petAutoRange({ petUnit: 'source', unitOptions: [
      { unit: 'SUVbw', available: true, autoWindowMin: -1, autoWindowMax: 50, controlWindowMax: 150 },
      { unit: 'source', available: true, autoWindowMin: 0, autoWindowMax: 2e-7, controlWindowMax: 1 }
    ] } as PetInfo)).toEqual({ petWindowMin: 0, petWindowMax: 2e-7, petControlWindowMax: 1 })
  })
})
