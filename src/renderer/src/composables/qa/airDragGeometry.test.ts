import { describe, expect, it } from 'vitest'
import { airDragGeometry } from './airDragGeometry'

// 10 mm radius, with source pixels spaced 2 mm across and 1 mm down.
// The displayed source axes are rotated and mirrored.
const geometry = { center:[50,40], radii:[5,10], diameter:20, size:[100,80],
  matrix:[0,-15,-20,0,300,200] } as const

describe('direct air-circle manipulation', () => {
  it('translates by the press-relative displacement in the source basis', () => {
    expect(airDragGeometry(geometry,[4,-3],null)).toEqual({center:[51,38],diameter:20})
    expect(airDragGeometry(geometry,[0,0],null)).toEqual({center:[50,40],diameter:20})
    expect(airDragGeometry(geometry,[4000,4000],null)?.center).toEqual([5,10])
  })
  it('uses only the chosen signed physical axis and clamps the entire disk', () => {
    expect(airDragGeometry(geometry,[-4,-12],0)).toEqual({center:[50,40],diameter:36})
    expect(airDragGeometry(geometry,[4,-12],3)?.diameter).toBe(24)
    expect(airDragGeometry(geometry,[0,500],0)?.diameter).toBe(2)
    expect(airDragGeometry(geometry,[0,-500],0)?.diameter).toBe(78)
    expect(airDragGeometry({...geometry,matrix:[0,0,0,0,0,0]},[2,2],null)).toBeNull()
  })
})
