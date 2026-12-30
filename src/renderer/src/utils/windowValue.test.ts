import { describe, expect, it } from 'vitest'
import { formatPetWindowNumber, formatWindowNumber, windowLabelParts } from './windowValue'

describe('window values on the image and in presets', () => {
  it.each([0.0147, 700.00049, 699.99951, -700.88433, -700.88434, 1.0000001, 0.50000002, 0.50000003, 1.47e-8])(
    'keeps a displayed %s distinct even in a very narrow window',
    value => expect(Number(formatWindowNumber(value))).toBe(value)
  )

  it('keeps ordinary levels compact', () => {
    expect([1500, -600, 0.26, 0, -0].map(formatWindowNumber)).toEqual(['1500', '-600', '0.26', '0', '0'])
    expect(formatPetWindowNumber(3.6307586669921875)).toBe('3.63076')
  })

  it('retains the exact decimal even for adjacent representable levels', () => {
    const one = { ww: 1.0000001, wl: 1 + Number.EPSILON }
    const two = { ...one, wl: 1 + 2 * Number.EPSILON }
    expect(windowLabelParts('W: 1 L: 1', one)?.join('')).toBe('W: 1.0000001 L: 1.0000000000000002')
    expect(windowLabelParts('W: 1 L: 1', two)?.join('')).toBe('W: 1.0000001 L: 1.0000000000000004')
  })
})
