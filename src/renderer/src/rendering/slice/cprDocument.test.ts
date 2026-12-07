import { expect, it } from 'vitest'
import { encodePath, readPath } from './cprDocument'
import type { CprDraft } from './cpr'

const draft: CprDraft = { plane: 'mpr-cor', column: 2, query: { viewId: 'temporaryView', dataVersion: 'temporarySource',
  points: [[2,4,6],[3,4,8]], pathId: 'a', pathRevision: 3, projection: 'mean', thicknessMm: 2, widthMm: 8 } }
const source = {seriesUid:'1.2.3',frameOfReferenceUid:'2.3.4',fingerprint:'0'.repeat(64)}
it('persists LPS and arc distance, without persisting transport identity', () => {
  const file = encodePath(source,draft,1)
  expect(file).not.toMatch(/temporaryView|temporarySource/)
  expect(readPath(file,source)).toMatchObject({points:draft.query.points, distanceMm:1, plane:'mpr-cor', projection:'mean'})
})
it('rejects source mismatch, unsupported versions and malformed paths', () => {
  const file=encodePath(source,draft,1)
  expect(()=>readPath(file,{...source,fingerprint:'1'.repeat(64)})).toThrow()
  for(const change of [{version:2}, {points:[[1,2,3]]}, {points:[[0,0,0],[1,0,0],[0,0,0]]},
    {distanceMm:999}, {widthMm:"8"}, {points:[[0,0,0],[0,0,0]]}]) {
    expect(()=>readPath(JSON.stringify({...JSON.parse(file), ...change}),source)).toThrow()
  }
})
