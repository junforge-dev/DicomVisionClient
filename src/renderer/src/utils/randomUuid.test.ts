import { afterEach, expect, it, vi } from 'vitest'
import { randomUuid, tryRandomUuid } from './randomUuid'

afterEach(() => vi.unstubAllGlobals())

it('uses the browser UUID method when available', () => {
  const getRandomValues = vi.fn()
  const id = '0abd47a9-26f2-4acd-aec3-a2fec700aebb'
  vi.stubGlobal('crypto', { randomUUID: () => id, getRandomValues })
  expect(randomUuid()).toBe(id)
  expect(getRandomValues).not.toHaveBeenCalled()
})

it('formats browser-supplied bytes as a version 4 UUID', () => {
  vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => bytes.fill(0xff) })
  expect(randomUuid()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff')
})

it.each([undefined, {}, { getRandomValues: () => {} }])('keeps the workspace fallback separate from request IDs', api => {
  vi.stubGlobal('crypto', api)
  expect(tryRandomUuid()).toBeUndefined()
  expect(() => randomUuid()).toThrow('unique identifier')
})
