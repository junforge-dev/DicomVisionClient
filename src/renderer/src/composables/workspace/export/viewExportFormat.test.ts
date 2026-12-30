import { afterEach, describe, expect, it } from 'vitest'
import type { ViewerTabItem } from '../../../types/viewer'
import { acceptSlice, clearSliceViewports, getSliceViewport } from '../../../rendering/slice/runtime'
import { createRenderedImageUrlRegistry } from '../views/renderedImageUrlRegistry'
import { supportsExportOption } from './viewExportFormat'

let id = 0
const urls = createRenderedImageUrlRegistry({ createObjectUrl: () => 'blob:geometry' + ++id, revokeObjectUrl: () => {} })
afterEach(() => { urls.revokeAll(); clearSliceViewports() })

function raster(viewId: string, checked?: boolean) {
  return urls.create(new Uint8Array([1]), 'image/png', {
    viewId, frameId: 'checked' + id, dataVersion: 'v', supportsSourceGeometryExport: checked
  })
}

function scalar(viewId: string, checked = true) {
  return acceptSlice({
    protocol: 'slice-v1', viewId, requestId: '', generation: 0, frameId: 'f1', dataVersion: 'v', byteOrder: 'little',
    geometry: { width: 1, height: 1, spacing: [1, 1], frameOfReferenceUid: '1.4',
      pixelToPatient: [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],
      patientToPixel: [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]] },
    layers: [{ key: 'image', dtype: 'float32', channels: 1, byteOffset: 0, byteLength: 4, unit: 'HU', monochrome1: false }],
    metadata: { slice_info:{current:0,total:3}, supportsSourceGeometryExport:checked }
  }, new Float32Array(1).buffer)!.source
}

function formats(tab: Partial<ViewerTabItem>, key = 'single') {
  return ['png', 'dicom', 'dicom-sr', 'dicom-gsps'].filter(f => supportsExportOption(f, tab as ViewerTabItem, key))
}
const images = ['png', 'dicom']
const spatial = [...images, 'dicom-sr']
const original = [...spatial, 'dicom-gsps']

describe('source-specific DICOM export formats', () => {
  it('does not infer source mapping support from the global render mode, URL scheme or a sibling view', () => {
    const tab = { viewType: 'Stack' as const, viewId: 'v' }
    for (const imageSrc of [raster('v'), raster('v', false), raster('other', true), scalar('v', false), '', 'blob:old']) {
      expect(formats({ ...tab, imageSrc })).toEqual(images)
    }
    // A newly selected view can still have an old numeric paint attached.
    const imageSrc = raster('v', true)
    expect(formats({ ...tab, imageSrc })).toEqual(images)
    clearSliceViewports()
    expect(formats({ ...tab, imageSrc })).toEqual(original)
    expect(formats({ ...tab, viewType: 'PET', imageSrc })).toEqual(spatial)
    expect(formats({ ...tab, imageSrc, pseudocolorPreset: 'hotIron' })).toEqual(spatial)
    urls.revoke(imageSrc)
    expect(formats({ ...tab, imageSrc })).toEqual(images)
  })

  it('reads the target pane of side-by-side views and layouts without borrowing a fallback slot', () => {
    const tab = { viewType: 'Layout', layoutSlots: [
      { id: 'a', viewType: 'Stack', viewId: 'first', imageSrc: raster('first', true) },
      { id: 'b', viewType: 'Stack', viewId: 'second', imageSrc: raster('second') }
    ] } as ViewerTabItem
    expect(formats(tab, 'a')).toEqual(original)
    expect(formats(tab, 'b')).toEqual(images)
    expect(formats(tab, 'closed')).toEqual(images)
  })

  it.each(['fusion-pet-ax','fusion-ct-ax','fusion-overlay-ax','fusion-pet-cor-mip'] as const)(
    'only exports a source-checked single-volume numeric axial SR in %s', key => {
      const tab = { viewType: 'PETCTFusion', fusionViewIds: { [key]: 'f' } } as ViewerTabItem
      const on = (source: string) => formats({ ...tab, fusionImages: { [key]: source } }, key)
      expect(on(raster('f', true))).toEqual(images)
      expect(on(scalar('f', false))).toEqual(images)
      expect(on(scalar('f', true))).toEqual(key === 'fusion-ct-ax' || key === 'fusion-pet-ax' ? spatial : images)
    })

  it.each(['MPR','4D'] as const)('excludes projections and requires a valid %s plane', viewType => {
    const tab: Partial<ViewerTabItem> = { viewType, viewportViewIds: { 'mpr-ax': 'a' }, viewportMeasurements: {
      'mpr-ax': [{measurementId:'l',toolType:'line',points:[],labelLines:[]}]
    }, viewportImages: { 'mpr-ax': scalar('a') } }
    expect(formats(tab, 'mpr-ax')).toEqual(spatial)
    expect(formats(tab, 'volume')).toEqual(images)
    tab.mprMipConfig = { ...tab.mprMipConfig!, enabled: true }
    expect(formats(tab, 'mpr-ax')).toEqual(images)
  })

  it('does not offer GSPS when the numeric display cannot be represented', () => {
    const tab = { viewType: 'Stack' as const, viewId: 'v', imageSrc: scalar('v') }
    const view = getSliceViewport('v')!
    expect(formats(tab)).toEqual(original)
    view.display.transform.rotation = 3
    expect(formats(tab)).toEqual(spatial)
    view.display.transform.rotation = 90
    view.display.layers.image.preset = 'hotIron'
    expect(formats(tab)).toEqual(spatial)
    view.display.layers.image.preset = 'bw'
    view.requestedIndex = 2
    expect(formats(tab)).toEqual(images)
  })
})
