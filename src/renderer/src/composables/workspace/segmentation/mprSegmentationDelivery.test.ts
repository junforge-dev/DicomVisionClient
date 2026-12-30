import { expect, it } from 'vitest'
import { createDefaultMprSegmentationConfig, type ViewerTabItem } from '../../../types/viewer'
import { deliveryVersion, interruptSegmentation, settleSegmentation, type SegmentationDelivery } from './mprSegmentationDelivery'

function draft() {
  const edit: SegmentationDelivery = { revision: 11, dataVersion: 'first', viewId: 'ax', state: 'waiting' }
  const tab = {
    mprSegmentationConfig: { ...createDefaultMprSegmentationConfig(), supportsDataVersionCheck: true,
      clientRevision: 11, thresholdRegions: [{ stats: { sampleCount: 75 } }],
      voiSpheres: [{ stats: { sampleCount: 9 } }], voiSphere: { stats: { sampleCount: 9 } } },
    mprSegmentationDelivery: edit, viewportViewIds: { 'mpr-ax': 'ax' },
    viewportLoadingProgress: { 'mpr-ax': { viewId: 'ax' }, 'mpr-sag': { viewId: 'other' } },
    viewportSegmentationOverlays: { 'mpr-ax': {} }
  } as unknown as ViewerTabItem
  return { edit, tab }
}

it('binds a drag to the volume first presented and keeps the missing capability distinct from a missing image', () => {
  const { tab, edit } = draft()
  tab.mprSegmentationDelivery = { ...edit, state: 'moving' }
  expect(deliveryVersion(tab, 'next')).toBe('first')
  tab.mprSegmentationDelivery = null
  expect(deliveryVersion(tab, 'next')).toBe('next')
  expect(deliveryVersion(tab, null)).toBeNull()
  delete tab.mprSegmentationConfig!.supportsDataVersionCheck
  expect(deliveryVersion(tab, 'next')).toBeUndefined()
})

it('retires statistics on refusal without clearing images or unrelated indications', () => {
  const { edit, tab } = draft()
  const refused = settleSegmentation(tab, edit, 'stale-interaction')
  expect(refused.mprSegmentationConfig).toMatchObject({
    thresholdRegions: [{ stats: null }], voiSpheres: [{ stats: null }], voiSphere: { stats: null }
  })
  expect(refused.viewportLoadingProgress).toEqual({ 'mpr-sag': { viewId: 'other' } })
  expect(refused.viewportSegmentationOverlays).toEqual({})
  expect(refused.mprSegmentationPreviewRevision).toBe(11)
  expect(refused.mprSegmentationDelivery?.state).toBe('stale-interaction')
  expect(settleSegmentation(tab, edit, 'applied').mprSegmentationDelivery).toBeNull()
})

it('ignores responses for an old try, different revision or replaced view even with the same tab key', () => {
  const { edit, tab } = draft()
  expect(settleSegmentation(tab, { ...edit }, 'stale-interaction')).toBe(tab)
  tab.mprSegmentationConfig!.clientRevision++
  expect(settleSegmentation(tab, edit, 'stale-interaction')).toBe(tab)
  tab.mprSegmentationConfig!.clientRevision--
  tab.viewportViewIds = { 'mpr-ax': 'another' }
  expect(settleSegmentation(tab, edit, 'applied')).toBe(tab)
})

it.each([true, false])('discards an interrupted draft without reviving its statistics (versioned %s)', versioned => {
  const { edit, tab } = draft()
  const current = tab.mprSegmentationConfig!
  tab.mprSegmentationBeforeMove = {
    ...current, clientRevision: 6, supportsDataVersionCheck: versioned,
    thresholdRegions: [{ ...current.thresholdRegions[0]!, thresholdHu: -100 }]
  }
  tab.mprSegmentationPreviewRevision = edit.revision
  tab.mprSegmentationDelivery = versioned ? { ...edit, state: 'moving' } : null
  const restored = interruptSegmentation(tab)
  const expected = versioned ? 11 : 12
  expect(restored.mprSegmentationBeforeMove).toBeNull()
  expect(restored.mprSegmentationConfig).toMatchObject({
    clientRevision: expected, thresholdRegions: [{ thresholdHu: -100, stats: null }],
    voiSpheres: [{ stats: null }], voiSphere: { stats: null }
  })
  expect(restored.mprSegmentationDelivery?.state).toBe(versioned ? 'unconfirmed' : undefined)
  expect(restored.mprSegmentationPreviewRevision).toBe(expected)
  expect(restored.viewportSegmentationOverlays).toEqual({})
  expect(interruptSegmentation(restored)).toBe(restored)
  expect(settleSegmentation(restored, edit, 'applied')).toBe(restored)
})
