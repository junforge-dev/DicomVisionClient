import { describe, expect, it } from 'vitest'
import { registerPresentedExportPane } from '../../../rendering/presentedExportFrame'
import { createDefaultMprSegmentationConfig, type ViewerTabItem } from '../../../types/viewer'
import { createMprGesturePreview } from './mprGesturePreview'

describe('MPR drag ownership', () => {
  it.each(['numeric', 'remote'] as const)('binds a %s drag to the painted plane, not just a reference', mode => {
    const a = 'volume::' + 'a'.repeat(64)
    const b = 'volume::' + 'b'.repeat(64)
    const tab = {
      viewType: 'MPR', key: 'm', seriesId: 'ct',
      viewportViewIds: { 'mpr-ax': 'main', 'mpr-cor': 'reference' },
      mprSegmentationConfig: { ...createDefaultMprSegmentationConfig(), supportsDataVersionCheck: true }
    } as ViewerTabItem
    const versions: Record<string, string | null> = { main: null, reference: a }
    const remove = Object.entries(tab.viewportViewIds!).map(([key, id]) => registerPresentedExportPane({
      matches: (viewId, plane) => viewId === id && plane === key,
      readIdentity: () => {
        const dataVersion = versions[id]
        return dataVersion ? { mode, dataVersion, frameId: 'shown-' + id } : null
      },
      read: () => null,
      readNumericCorners: () => null
    }))
    try {
      const preview = createMprGesturePreview(() => tab)
      const begin = () => preview.begin('mpr-ax', 'main', tab.mprSegmentationConfig!.clientRevision)
      expect(begin()).toBeNull()
      versions.main = b
      expect(begin()).toBeNull()
      versions.main = a
      const first = begin()!
      expect(first.valid()).toBe(true)
      versions.reference = null
      expect(first.valid()).toBe(true)
      first.preview(tab.mprSegmentationConfig!)
      expect(preview.read('mpr-ax', 'main')).toBe(tab.mprSegmentationConfig)
      versions.main = b
      expect(preview.read('mpr-ax', 'main')).toBeNull()
      expect(first.valid()).toBe(false)
      first.close()
      const next = begin()!
      expect(next.valid()).toBe(true)
      next.close()
    } finally {
      remove.forEach(dispose => dispose())
    }
  })
})
