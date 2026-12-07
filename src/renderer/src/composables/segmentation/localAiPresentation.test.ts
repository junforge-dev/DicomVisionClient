import { expect, it } from 'vitest'
import { reasonLabel } from './localAiPresentation'

it('describes a collection conflict without claiming the AI environment is unavailable', () => {
  expect(reasonLabel('collection-revision-conflict', false)).toBe(
    'Masks changed. Review the current masks, then retry Import Result when preparation is complete.')
  expect(reasonLabel('collection-revision-conflict', true)).not.toContain('collection-revision-conflict')
})

it('explains unverified derived DICOM eligibility in both locales', () => {
  expect(reasonLabel('unsupported-derived-ct', false)).toMatch(/locally verified derived CT/i)
  expect(reasonLabel('unsupported-derived-ct', true)).toMatch(/本地验证的衍生 CT/)
})
