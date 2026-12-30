import { expect, test } from 'vitest'
import { registerPresentedExportPane } from '../../../rendering/presentedExportFrame'
import type { ViewerTabItem } from '../../../types/viewer'
import { createRenderedImageUrlRegistry, renderedFrameIdentity } from '../views/renderedImageUrlRegistry'
import { checkedClipToken, clipOrigin } from './volumeClipFrame'

const token = 'a'.repeat(64)
const first = { tabKey: 'tab', viewportKey: 'volume', viewId: 'v', frameId: 'f', dataVersion: 'data', token }

test('uses the camera on the presented URL and refuses old, ambiguous and retired images', () => {
  const tab = { key: 'tab', viewType: '3D', viewId: 'v' } as ViewerTabItem
  const registry = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:full', revokeObjectUrl: () => {} })
  const url = registry.create(new Uint8Array([1]), 'image/png', {
    viewId: 'v', frameId: 'f', dataVersion: 'data', volumeClipToken: token
  })
  const pane = {
    matches: (viewId: string, key: string) => viewId === 'v' && key === 'volume',
    readIdentity: () => renderedFrameIdentity(url, 'v'),
    read: () => null, readNumericCorners: () => null
  }
  const retire = registerPresentedExportPane(pane)
  try {
    const start = clipOrigin(tab, 'volume')
    expect(start).toEqual(first)
    expect(checkedClipToken(start, clipOrigin(tab, 'volume'))).toBe(token)
    const removeSecond = registerPresentedExportPane({ ...pane })
    try {
      expect(clipOrigin(tab, 'volume')).toBeNull()
    } finally {
      removeSecond()
    }
    registry.revoke(url)
    expect(checkedClipToken(start, clipOrigin(tab, 'volume'))).toBeNull()
  } finally {
    retire()
  }
})

test.each([
  { token: undefined }, { token: 'b'.repeat(64) }, { frameId: 'changed' }, { dataVersion: 'replacement' },
  { tabKey: 'other' }, { viewId: 'v2' }, { viewportKey: 'other' }
])('cancels a cut on a changed target %o', change => {
  expect(checkedClipToken(first, { ...first, ...change })).toBeNull()
})

test('does not infer a missing camera on an old server, a mismatched slot or a preview', () => {
  const old = { ...first, token: undefined }
  expect(checkedClipToken(old, old)).toBeNull()
  expect(checkedClipToken(null, first)).toBeNull()
  const layout = { key: 'tab', viewType: 'Layout', layoutSlots: [{ id: 'slot', viewId: 'v' }] } as ViewerTabItem
  const dispose = registerPresentedExportPane({
    matches: (viewId, key) => viewId === 'v' && key === 'slot',
    readIdentity: () => ({ mode: 'remote', frameId: 'f', dataVersion: 'data', volumeClipToken: token }),
    read: () => null, readNumericCorners: () => null
  })
  try {
    expect(clipOrigin(layout, 'slot')).toEqual({ ...first, viewportKey: 'slot' })
    expect(clipOrigin(layout, 'missing')).toBeNull()
  } finally {
    dispose()
  }
})
