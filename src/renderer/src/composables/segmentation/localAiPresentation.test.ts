import { expect, it } from 'vitest'
import { reasonLabel } from './localAiPresentation'

it('describes a collection conflict without claiming the AI environment is unavailable', () => {
  expect(reasonLabel('collection-revision-conflict', false)).toBe(
    'Masks changed. Review the current masks, then retry Import Result when preparation is complete.')
  expect(reasonLabel('collection-revision-conflict', true)).not.toContain('collection-revision-conflict')
})
