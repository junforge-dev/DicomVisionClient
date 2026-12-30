import { expect, it } from 'vitest'
import { viewerDiagnostic } from './viewerDiagnostic'

it('keeps the operation and numeric status without recording viewer, request or filesystem data', () => {
  const cause = Object.assign(new Error('local/file.dcm'), {
    config: { data: 'annotation', headers: { 'X-DicomVision-Workspace': 'workspace' } },
    response: { status: 409, data: 'detail' }
  })
  expect(viewerDiagnostic('Export failed.', cause)).toBe('Export failed. (HTTP 409)')
})

it.each([null, undefined, '400/annotation', 399, 600, 500.2, {}, []])(
  'drops non-HTTP or arbitrary values %j',
  status => expect(viewerDiagnostic('Load failed.', { response: { status } })).toBe('Load failed.')
)
