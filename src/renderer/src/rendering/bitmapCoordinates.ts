/** Coordinates from the DOM are measured from the outside edge of the picture.
 * Remote drawing commands use indices of bitmap sample centers, normalized
 * by the encoded width and height. Numerical canvases already use edge axes.
 */
export type VisibleRaster = HTMLCanvasElement | HTMLImageElement

export function visibleRaster(container: Element): VisibleRaster | null {
  return container.querySelector<HTMLCanvasElement>('canvas.viewer-numeric-slice') ??
    container.querySelector<HTMLImageElement>('img.viewer-image-buffer--active') ??
    container.querySelector<HTMLImageElement>('img.viewer-image:not(.viewer-image-buffer)')
}

export function getContainedImageRect(box: DOMRect, width: number, height: number): DOMRect {
  if (!width || !height || !box.width || !box.height) return box
  const aspect = width / height
  if (box.width / box.height > aspect) {
    const w = box.height * aspect
    return new DOMRect(box.left + (box.width - w) / 2, box.top, w, box.height)
  }
  const h = box.width / aspect
  return new DOMRect(box.left, box.top + (box.height - h) / 2, box.width, h)
}

export function bitmapSampleRect(rect: DOMRect, width: number, height: number): DOMRect {
  if (!(width > 0 && height > 0)) return rect
  return new DOMRect(rect.left + 0.5 * rect.width / width, rect.top + 0.5 * rect.height / height,
    rect.width, rect.height)
}

// Only a decoded remote buffer has the server's bitmap coordinate system.
// Neither the backing resolution of a numeric canvas nor devicePixelRatio is
// the sampling interval of a remote preview.
export function remoteBuffer(surface: VisibleRaster | null): surface is HTMLImageElement {
  return surface instanceof HTMLImageElement && surface.classList.contains('viewer-image-buffer--active') &&
    surface.naturalWidth > 0 && surface.naturalHeight > 0
}

export function renderedRect(el: VisibleRaster): DOMRect {
  const box = el.getBoundingClientRect()
  return el instanceof HTMLCanvasElement ? box : getContainedImageRect(box, el.naturalWidth, el.naturalHeight)
}

export function drawingRect(el: VisibleRaster): DOMRect {
  const rect = renderedRect(el)
  return remoteBuffer(el) ? bitmapSampleRect(rect, el.naturalWidth, el.naturalHeight) : rect
}

export function drawingPoint(event: Pick<PointerEvent, 'clientX' | 'clientY'>, surface: VisibleRaster, rect = drawingRect(surface)) {
  if (!(rect.width > 0 && rect.height > 0)) return null
  const bitmap = remoteBuffer(surface)
  const maxX = bitmap ? (surface.naturalWidth - 1) / surface.naturalWidth : 1
  const maxY = bitmap ? (surface.naturalHeight - 1) / surface.naturalHeight : 1
  return {
    x: Math.max(0, Math.min(maxX, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(maxY, (event.clientY - rect.top) / rect.height))
  }
}
