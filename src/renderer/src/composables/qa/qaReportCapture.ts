import type { QaWaterAnalysis } from '../../types/viewer'
import { displayMatrix, project2 } from '../../rendering/slice/geometry'
import { drawSlice } from '../../rendering/slice/renderer'
import { getSliceViewport } from '../../rendering/slice/runtime'

export type QaReportKind = 'air' | 'water'

/** Freeze pixels and ellipses in one synchronous turn, before opening a preview. */
export function captureQaReportImage(analysis: QaWaterAnalysis, kind: QaReportKind): string {
  const { source, sample } = analysis
  if (!source || !sample || analysis.status !== 'ready') throw new Error('No source')
  const stage = Array.from(document.querySelectorAll<HTMLElement>('[data-qa-presented-source]')).find(el =>
    el.dataset.qaPresentedSource === source && el.dataset.qaPresentedIndex === String(sample.index))
  if (!stage) throw new Error('Frame not presented')
  const layer = document.createElement('canvas')
  const rois = analysis.rois.filter(r => (r.kind === 'air') === (kind === 'air'))
  if (!rois.length) throw new Error('Missing ROI')
  const transforms: number[][] = []
  if (source.startsWith('slice:')) {
    const view = getSliceViewport(analysis.viewId ?? '')
    if (!view || view.source !== source || view.frame.header.metadata.slice_info?.current !== sample.index ||
        (view.requestedIndex != null && view.requestedIndex !== sample.index) || !view.width || !view.height) {
      throw new Error('Frame has changed')
    }
    const scale = Math.min(1, 1200 / Math.max(view.width, view.height))
    // The capture retains the viewport pan in CSS pixels. Downsample after drawing.
    const base = document.createElement('canvas')
    drawSlice(view.frame, view.display, base, view.width, view.height)
    layer.width = Math.max(1, Math.round(view.width * scale))
    layer.height = Math.max(1, Math.round(view.height * scale))
    const ctx = layer.getContext('2d')
    if (!ctx) throw new Error('No capture surface')
    ctx.drawImage(base, 0, 0, layer.width, layer.height)
    const m = displayMatrix(view.frame.header.geometry, view.display.transform, view.width, view.height)
    const sx = layer.width / view.width, sy = layer.height / view.height
    for (const r of rois) {
      if (!r.sourceCenter || !r.sourceRadii) throw new Error('Missing source geometry')
      const [x,y] = project2(m, r.sourceCenter), [rx,ry] = r.sourceRadii
      transforms.push([m[0]*rx*sx,m[1]*rx*sy,m[2]*ry*sx,m[3]*ry*sy,x*sx,y*sy])
    }
  } else {
    const image = Array.from(stage.querySelectorAll('img')).find(el => el.currentSrc === source && el.complete)
    if (!image?.naturalWidth || !image.naturalHeight) throw new Error('Image unavailable')
    const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight))
    layer.width = Math.max(1, Math.round(image.naturalWidth * scale))
    layer.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const ctx = layer.getContext('2d')
    if (!ctx) throw new Error('No capture surface')
    ctx.drawImage(image, 0, 0, layer.width, layer.height)
    for (const r of rois) {
      if (!r.axisX || !r.axisY) throw new Error('Missing canvas geometry')
      transforms.push([r.axisX[0]*layer.width,r.axisX[1]*layer.height,r.axisY[0]*layer.width,
        r.axisY[1]*layer.height,r.center.x*layer.width,r.center.y*layer.height])
    }
  }
  const ctx = layer.getContext('2d')!
  ctx.lineWidth = Math.max(1.5, layer.width/500)
  transforms.forEach(([a,b,c,d,x,y], i) => {
    ctx.strokeStyle = kind === 'air' ? '#fbbf24' : '#7dd3fc'
    ctx.setLineDash(rois[i].kind === 'noise' ? [5,4] : [])
    ctx.beginPath()
    ctx.save()
    ctx.transform(a,b,c,d,x,y)
    ctx.arc(0,0,1,0,2*Math.PI)
    ctx.restore()
    ctx.stroke()
    if (kind === 'air' && rois.length > 1) {
      const number = rois[i].id.slice(4) || '1'
      ctx.save()
      ctx.font = 'bold 12px sans-serif'
      ctx.textAlign = 'center'
      const tx = Math.max(8, Math.min(layer.width-8, x)), ty = Math.max(13, y-Math.hypot(b,d)-3)
      ctx.strokeStyle = '#17191a'
      ctx.lineWidth = 3
      ctx.strokeText(number,tx,ty)
      ctx.fillStyle = '#fbbf24'
      ctx.fillText(number,tx,ty)
      ctx.restore()
    }
  })
  return layer.toDataURL('image/png')
}
