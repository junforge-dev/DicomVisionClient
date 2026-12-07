import { expect,it } from 'vitest'
import { noduleSection } from './noduleSection'

const corners = [0,4].flatMap(x => [0,4].flatMap(y => [0,4].map(z => [x,y,z])))
const plane = (z:number) => [[2,0,0,-2],[0,1,0,1],[0,0,1,z],[0,0,0,1]]
it('intersects the actual edges in patient space and preserves anisotropic image coordinates', () => {
  for (const z of [0,2,4]) expect(noduleSection(corners,plane(z))).toEqual([[1,-1],[3,-1],[3,3],[1,3]])
  expect(noduleSection(corners,plane(5))).toEqual([])
  const oblique = [[1,1,1,2],[-1,1,1,2],[0,-2,1,2],[0,0,0,1]]
  expect(noduleSection(corners,oblique)).toHaveLength(6)
})
