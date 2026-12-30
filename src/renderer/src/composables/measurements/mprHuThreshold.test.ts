import { describe, it, expect } from 'vitest'
import { normalizeMprSegmentationConfig, type MprThresholdRegion } from '../../types/viewer'
import { segmentationThreshold, matchesThreshold, wireMprSegmentationConfig } from './mprSegmentationThreshold'

describe('HU range semantics', () => {
  it.each([[-31, false], [-30, false], [-29.99, true], [0, true], [45.5, true], [45.51, false],
    [NaN, false], [Infinity, false]] as const)('selects a finite centre that satisfies -30 < %s <= 45.5', (value, included) => {
    expect(matchesThreshold(value, -30, 45.5)).toBe(included)
  })

  it('constrains the mobile and desktop lower controls and keeps a single threshold unbounded', () => {
    const region = { thresholdMode: 'hu', thresholdHu: -30 } as MprThresholdRegion
    expect(segmentationThreshold({ ...region, upperThreshold: -28.25 }, false).max).toBe(-29)
    expect(segmentationThreshold({ ...region, upperThreshold: 45 }, false).max).toBe(44)
    expect(segmentationThreshold(region, false).max).toBe(3071)
    expect(matchesThreshold(5000, 300)).toBe(true)
  })

  it('deletes the final region without activating the legacy whole-image overlay', () => {
    const source = normalizeMprSegmentationConfig({ enabled: true, lowerValue: -30, upperValue: 45,
      supportsUpperThreshold: true, thresholdRegions: [] })
    const op = wireMprSegmentationConfig(source)
    expect(op.thresholdRegions).toEqual([])
    for (const key of ['lowerValue', 'upperValue', 'supportsUpperThreshold']) {
      expect(op).not.toHaveProperty(key)
      expect(source).toHaveProperty(key)
    }
  })
})
