import {beforeEach, describe, expect, it} from 'vitest'
import { readAirSnapshot, writeAirSnapshot, forgetAirSnapshot } from './airSnapshotStore'

const fp = 'a'.repeat(64), other = 'b'.repeat(64)
const circles = [{id:'air-2', center:[12.5,23] as [number,number],diameterMm:8}]
beforeEach(() => localStorage.clear())

describe('local air snapshots', () => {
  it('stores only source-bound geometry and selection; an empty layout is not a deleted snapshot', () => {
    writeAirSnapshot(fp,circles,'air-2')
    expect(readAirSnapshot(fp)).toEqual({state:'ready',placements:circles,selected:'air-2'})
    expect(readAirSnapshot(other).state).toBe('absent')
    const saved = JSON.parse(localStorage.getItem(localStorage.key(0)!)!)
    expect(Object.keys(saved).sort()).toEqual(['fingerprint','placements','selected','version'])
    writeAirSnapshot(fp,[],'')
    expect(readAirSnapshot(fp)).toEqual({state:'ready',placements:[],selected:''})
    forgetAirSnapshot(fp)
    expect(readAirSnapshot(fp).state).toBe('absent')
  })
  it('rejects mismatched fingerprints, duplicate IDs, malformed geometry and unknown versions', () => {
    writeAirSnapshot(fp,circles,'air-2')
    const key = localStorage.key(0)!, record = JSON.parse(localStorage.getItem(key)!)
    for (const patch of [{fingerprint:other},{version:2},{selected:'air'},{placements:[...circles,...circles]},
      {placements:[{...circles[0],diameterMm:0}]},{placements:[{...circles[0],center:[null,0]}]}]) {
      localStorage.setItem(key,JSON.stringify({...record,...patch}))
      expect(readAirSnapshot(fp).state).toBe('invalid')
      expect(localStorage.getItem(key)).not.toBeNull()
    }
  })
})
