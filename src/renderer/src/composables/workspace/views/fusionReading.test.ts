import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FusionPaneKey, ViewerTabItem } from '../../../types/viewer'
import { createFusionReading, fusionNavigationLabel } from './fusionReading'

const pet = 'fusion-pet-ax'
const ct = 'fusion-ct-ax'
const mip = 'fusion-pet-cor-mip'

function setup() {
  const tab = {
    key: 'group', viewType: 'PETCTFusion', fusionViewIds: { [pet]: 'pet', [ct]: 'ct', [mip]: 'mip' },
    fusionImages: { [pet]: 'pet-1', [ct]: 'ct-1', [mip]: 'mip-1' },
    fusionPseudocolorPresets: { [pet]: 'bwinverse' },
    fusionImageRevisions: { [pet]: 1, [ct]: 1 }, fusionInfo: { revision: 1 },
    fusionSliceLabels: { [pet]: '5 / 8', [ct]: '9 / 16' }
  } as unknown as ViewerTabItem
  const warn = vi.fn()
  const reading = createFusionReading(() => tab, warn)
  function paint(key: FusionPaneKey, source: string, revision: number | null) {
    tab.fusionImageRevisions![key] = revision
    tab.fusionImages![key] = source
    reading.present(tab.fusionViewIds![key]!, key, source)
  }
  paint(pet, 'pet-1', 1)
  paint(ct, 'ct-1', 1)
  return { tab, reading, warn, paint }
}

describe('confirmed fusion image', () => {
  afterEach(() => vi.useRealTimers())

  it('waits for the PET pane even when another pane already has the new group revision', () => {
    const { tab, reading, paint } = setup()
    const step = reading.scroll(tab)!
    expect(reading.pending('pet')).toBe('scroll')
    expect(reading.pending('mip')).toBeNull()
    tab.fusionInfo!.revision = 3
    tab.fusionSliceLabels![ct] = '10 / 16'
    paint(ct, 'ct-3', 3)
    expect(reading.pending('ct')).toBe('scroll')
    step(3)
    expect(reading.pending('ct')).toBeNull()
    paint(pet, 'pet-2', 2)
    expect(reading.pending('pet')).toBe('scroll')
    paint(pet, 'preview', null)
    expect(reading.pending('pet')).toBe('scroll')
    tab.fusionImages![pet] = 'pet-3'
    tab.fusionImageRevisions![pet] = 3
    reading.present('pet', pet, 'pet-2')
    expect(reading.pending('pet')).toBe('scroll')
    reading.present('pet', pet, 'pet-3')
    expect(reading.pending('pet')).toBeNull()
    expect(reading.label('ct')).toBe('10 / 16')
    expect(reading.label('pet')).toBe('10 / 16')
    expect(tab.fusionSliceLabels?.[pet]).toBe('5 / 8')
    reading.clear()
  })

  it('uses the CT grid at the same revision and keeps the projection independent', () => {
    const { tab, reading, paint } = setup()
    const overlay = 'fusion-overlay-ax'
    expect(fusionNavigationLabel(tab, pet)).toBe('9 / 16')
    tab.fusionSliceLabels![mip] = '1 / 1'
    expect(fusionNavigationLabel(tab, mip)).toBe('1 / 1')
    paint(pet, 'pet-3', 3)
    expect(fusionNavigationLabel(tab, pet)).toBe('')
    tab.fusionImageRevisions![overlay] = 3
    tab.fusionSliceLabels![overlay] = '10 / 16'
    expect(fusionNavigationLabel(tab, pet)).toBe('10 / 16')
    tab.fusionSliceLabels![ct] = '10 / 16'
    paint(ct, 'ct-3', 3)
    expect(reading.label('pet')).toBe('10 / 16')
    tab.fusionImageRevisions = undefined
    tab.fusionSliceLabels![ct] = ''
    expect(fusionNavigationLabel(tab, pet)).toBe('10 / 16')
    tab.fusionSliceLabels![overlay] = '17 / 16'
    expect(fusionNavigationLabel(tab, pet)).toBe('')
    expect(fusionNavigationLabel(tab, 'single')).toBe('')
    reading.clear()
  })

  it('keeps the latest color and highest revision when receipts trail a burst', () => {
    const { tab, reading, paint } = setup()
    expect(reading.palette(tab, [pet], 'bwinverse')).toBeUndefined()
    const a = reading.palette(tab, [pet], 'rainbow')!
    const b = reading.palette(tab, [pet], 'hotiron')!
    expect(reading.pending('ct')).toBeNull()
    tab.fusionPseudocolorPresets![pet] = 'rainbow'
    b(3)
    paint(pet, 'two', 2)
    a(2)
    expect(reading.pending('pet')).toBe('palette')
    paint(pet, 'wrong-color', 4)
    expect(reading.pending('pet')).toBe('palette')
    tab.fusionPseudocolorPresets![pet] = 'hotiron'
    paint(pet, 'five', 5)
    expect(reading.pending('pet')).toBeNull()
    tab.fusionImages![pet] = 'slice:pet:5'
    expect(reading.palette(tab, [pet], 'rainbow')).toBeUndefined()
    reading.clear()
  })

  it('retains the requested CT step across axial panes only until the corresponding paint', () => {
    const { tab, reading, paint } = setup()
    const last = reading.scroll(tab, 15)!
    expect(reading.requested('pet', 16)).toBe(16)
    expect(reading.requested('ct', 16)).toBe(16)
    expect(reading.requested('mip', 16)).toBeUndefined()
    expect(reading.requested('pet', 8)).toBeUndefined()
    const middle = reading.scroll(tab, -7)!
    expect(reading.requested('ct', 16)).toBe(9)
    middle(3)
    paint(pet, 'last', 2)
    last(2)
    expect(reading.requested('pet', 16)).toBe(9)
    paint(pet, 'middle', 3)
    expect(reading.requested('pet', 16)).toBeUndefined()
    expect(reading.requested('ct', 16)).toBe(9)
    reading.clear()
    expect(reading.requested('ct', 16)).toBeUndefined()
  })

  it('requires a new socket frame and paint in each pane even if the old source is repainted', () => {
    const { tab, reading, paint } = setup()
    const late = reading.scroll(tab, 7)!
    reading.disconnect([tab])
    expect(reading.requested('pet', 16)).toBeUndefined()
    expect(reading.pending('ct')).toBe('reconnect')
    late(2)
    // Finish the old delayed decoder. Local resize also republishes the same source.
    paint(pet, 'old', 2)
    paint(ct, 'ct-1', 2)
    expect(reading.pending('pet')).toBe('reconnect')
    paint(ct, 'ct-2', 2)
    reading.received('ct', 'ct-2')
    paint(mip, 'mip-1', 2)
    reading.received('mip', 'mip-1')
    expect(reading.pending('ct')).toBe('reconnect')
    reading.received('pet', 'not-current')
    tab.fusionImages![pet] = 'pet-2'
    reading.received('pet', 'pet-2')
    expect(reading.pending('ct')).toBe('reconnect')
    paint(pet, 'pet-2', 2)
    expect(reading.pending('ct')).toBeNull()
    expect(reading.pending('pet')).toBeNull()
    reading.clear()
  })

  it('forgets a partial recovery on a second disconnect, closure or workspace change', () => {
    const { tab, reading, paint } = setup()
    reading.disconnect([tab])
    paint(ct, 'same', 1)
    reading.received('ct', 'same')
    reading.disconnect([tab])
    paint(ct, 'same', 1)
    paint(pet, 'new', 1)
    reading.received('pet', 'new')
    paint(mip, 'projection', 1)
    reading.received('mip', 'projection')
    expect(reading.pending('pet')).toBe('reconnect')
    reading.release('ct')
    expect(reading.pending('ct')).toBeNull()
    reading.clear()
    expect(reading.pending('pet')).toBeNull()
    reading.received('ct', 'same')
    expect(reading.pending('ct')).toBeNull()
  })

  it('does not mix volume bindings or fusion revisions across fresh replies', () => {
    const { tab, reading, paint } = setup()
    reading.disconnect([tab])
    paint(ct, 'ct:2', 2)
    reading.received('ct', 'ct:2', 'group-2')
    paint(mip, 'mip:2', 2)
    reading.received('mip', 'mip:2', 'group-2')
    paint(pet, 'pet:1', 1)
    reading.received('pet', 'pet:1', 'group-2')
    expect(reading.recovering('ct')).toBe(true)
    paint(pet, 'pet:2', 2)
    reading.received('pet', 'pet:2', 'group-1')
    expect(reading.recovering('ct')).toBe(true)
    reading.received('pet', 'pet:2', 'group-2')
    expect(reading.recovering('ct')).toBe(false)
    reading.clear()
  })

  it('requires a socket result even for a collapsed reference and its own paint before reading it again', () => {
    const { tab, reading, paint } = setup()
    reading.expand(tab, pet)
    reading.disconnect([tab])
    paint(pet, 'slice:pet:2', 2)
    reading.received('pet', 'slice:pet:2')
    tab.fusionImages![ct] = 'slice:ct:2'
    tab.fusionImages![mip] = 'slice:mip:2'
    tab.fusionImageRevisions![ct] = 2
    tab.fusionImageRevisions![mip] = 2
    reading.received('ct', 'slice:ct:2')
    expect(reading.recovering('pet')).toBe(true)
    reading.received('mip', 'slice:mip:2')
    expect(reading.recovering('pet')).toBe(false)
    expect(reading.pending('pet')).toBeNull()
    reading.expand(tab, null)
    expect(reading.pending('ct')).toBe('reconnect')
    paint(ct, 'slice:ct:2', 2)
    expect(reading.pending('ct')).toBeNull()
    expect(reading.pending('mip')).toBe('reconnect')
    reading.release('mip')
    expect(reading.pending('mip')).toBeNull()
    reading.clear()
  })

  it('discards an old owner and requires progress on a legacy receipt', () => {
    const { tab, reading, paint } = setup()
    const late = reading.scroll(tab)!
    reading.clear()
    expect(reading.label('pet')).toBeUndefined()
    const fresh = reading.scroll(tab)!
    late(1)
    fresh(null)
    paint(pet, 'same', 1)
    expect(reading.pending('pet')).toBe('scroll')
    paint(pet, 'next', 2)
    expect(reading.pending('pet')).toBeNull()
    reading.release('ct')
    expect(reading.pending('ct')).toBeNull()
    reading.clear()
  })

  it('drops a refused change or a lost callback with a warning, never replaying it', () => {
    vi.useFakeTimers()
    const { tab, reading, warn } = setup()
    reading.palette(tab, [pet], 'rainbow')!(false)
    expect(reading.pending('pet')).toBeNull()
    const late = reading.palette(tab, [pet], 'rainbow')!
    vi.advanceTimersByTime(10_001)
    expect(reading.pending('pet')).toBeNull()
    expect(warn).toHaveBeenCalledTimes(2)
    late(3)
    expect(reading.pending('pet')).toBeNull()
    reading.clear()
  })
})
