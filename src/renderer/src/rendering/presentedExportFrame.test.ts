import { afterEach, describe, expect, it } from 'vitest'
import { getPresentedMprDataVersion, registerPresentedExportPane } from './presentedExportFrame'
import type { MprViewportKey } from '../types/viewer'

const ids = { 'mpr-ax': 'axial', 'mpr-cor': 'coronal', 'mpr-sag': 'sagittal' }
const version = 'volume::' + '0'.repeat(64)
const release: Array<() => void> = []

function present(key: MprViewportKey, dataVersion: string | null) {
  release.push(registerPresentedExportPane({
    matches: (view, viewport) => ids[key] === view && key === viewport,
    read: () => null,
    readNumericCorners: () => null,
    readIdentity: () => dataVersion ? { mode: 'remote', frameId: 'frame', dataVersion } : null
  }))
}

afterEach(() => {
  for (const unregister of release.splice(0)) unregister()
})

describe('presented MPR source', () => {
  it('requires a visible, loaded plane and accepts a phone with a single visible plane', () => {
    expect(getPresentedMprDataVersion()).toBeNull()
    present('mpr-sag', null)
    expect(getPresentedMprDataVersion(ids)).toBeNull()
    present('mpr-cor', version)
    expect(getPresentedMprDataVersion(ids)).toBe(version)
    expect(getPresentedMprDataVersion({ 'mpr-cor': 'another' })).toBeNull()
  })

  it('allows all planes of the same volume', () => {
    present('mpr-sag', version)
    present('mpr-ax', version)
    present('mpr-cor', version)
    expect(getPresentedMprDataVersion(ids)).toBe(version)
  })

  it.each(['volume::short', 'volume::' + 'a'.repeat(64), 'other'])(
    'rejects conflicting or malformed volume identities', (conflict) => {
      present('mpr-sag', version)
      present('mpr-ax', conflict)
      expect(getPresentedMprDataVersion(ids)).toBeNull()
    }
  )

  it('cannot let a pending bitmap mask a conflicting confirmed volume', () => {
    release.push(registerPresentedExportPane({
      matches: (view, key) => view === ids['mpr-ax'] && key === 'mpr-ax',
      read: () => null,
      readNumericCorners: () => null,
      readIdentity: () => null,
      readDisplayedVolume: () => version
    }))
    expect(getPresentedMprDataVersion(ids)).toBeNull()
    expect(getPresentedMprDataVersion(ids, 'choose-import')).toBe(version)
    present('mpr-cor', 'volume::' + 'f'.repeat(64))
    expect(getPresentedMprDataVersion(ids, 'choose-import')).toBeNull()
  })

  it('does not choose an arbitrary duplicate display', () => {
    present('mpr-sag', version)
    present('mpr-sag', version)
    expect(getPresentedMprDataVersion(ids)).toBeNull()
  })
})
