import type { OrientationInfo, ScaleBarInfo } from '../types/viewer'
import type { PresentedExportFrame, PresentedPngGuides } from './presentedExportFrame'

const sides = ['top', 'right', 'bottom', 'left'] as const
type GuideSource = { orientation: OrientationInfo; scaleBar: ScaleBarInfo | null }

// The URL registry retains the original frame across pane remounts. Its lifetime
// also bounds these values; never rebind metadata to a cached bitmap.
const frozen = new WeakMap<PresentedExportFrame, GuideSource>()
export function bindGuideSource(frame: PresentedExportFrame, source: GuideSource): void {
  if (!frozen.has(frame)) frozen.set(frame, {
    orientation: { ...source.orientation }, scaleBar: source.scaleBar && { ...source.scaleBar }
  })
}
export const frozenGuideSource = (frame: PresentedExportFrame) => frozen.get(frame)

export function sameScale(a: ScaleBarInfo | null, b: ScaleBarInfo | null, width: number, frozen: boolean): boolean {
  if (!a || !b) return a === b
  return a.label === b.label && a.lengthNorm > 0 && b.lengthNorm > 0 &&
    (frozen ? a.lengthNorm === b.lengthNorm : Math.abs(a.lengthNorm - b.lengthNorm) * width <= 0.5)
}

// CSS extents can be fractional, while render surfaces can report rounded pixels.
export const sameExtent = (a: number, b: number) => Math.abs(a - b) <= 0.5

type Size = { width: number; height: number }
export function calibratedWidth(length: number, norm: number, imageWidth: number, stage: Size, bitmap: Size | null) {
  const ideal = norm * imageWidth
  const roundedViewport = bitmap && sameExtent(stage.width, bitmap.width) && sameExtent(stage.height, bitmap.height)
  if ((!roundedViewport && Math.abs(stage.width - imageWidth) > 1) || Math.abs(length - ideal) > 1) return false
  // The layout rounds the stage to pixels, then the bar to pixels. At native
  // resolution the bitmap can also differ by one pixel in its aspect fit.
  return sameExtent(length, ideal) || sameExtent(length, norm * Math.round(imageWidth)) ||
    (bitmap !== null && sameExtent(length, Math.round(norm * bitmap.width) * imageWidth / bitmap.width))
}

// Chromium/WebKit serialize computed color-mix(in srgb, ...) as color(srgb ...).
export function guideColor(css: string): string | null {
  if (/^#[\da-f]{6}$/i.test(css)) return css.toLowerCase()
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i.exec(css)
  const srgb = /^color\(srgb\s+([\d.e+-]+)\s+([\d.e+-]+)\s+([\d.e+-]+)\s*\)$/i.exec(css)
  const channels = (rgb || srgb)?.slice(1).map(v => Number(v) * (rgb ? 1 : 255))
  if (!channels?.every(v => Number.isFinite(v) && v >= 0 && v <= 255)) return null
  return '#' + channels.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')
}

function within(rect: DOMRect, image: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0 && rect.left >= image.left && rect.top >= image.top &&
    rect.right <= image.right && rect.bottom <= image.bottom
}

function visible(el: HTMLElement): boolean {
  return !el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
}

function readLabel(el: HTMLElement, image: DOMRect, expected: string) {
  const rect = el.getBoundingClientRect()
  if (!visible(el) || !within(rect, image) || el.textContent?.trim() !== expected) return null
  const style = getComputedStyle(el)
  const fontSize = Number(style.fontSize.replace(/px$/, '')) / image.height
  const color = guideColor(style.color)
  if (!color || !(fontSize > 0 && fontSize <= 1)) return null
  return { text: expected, x: (rect.left - image.left + rect.width / 2) / image.width,
    y: (rect.top - image.top + rect.height / 2) / image.height, color, fontSize }
}

export function readDirections(stage: HTMLElement, image: DOMRect, orientation: OrientationInfo) {
  const labels: NonNullable<PresentedPngGuides['directions']> = []
  for (const side of sides) {
    const expected = orientation[side]
    const nodes = stage.querySelectorAll<HTMLElement>('.viewer-orientation-label--' + side)
    if (!expected && !nodes.length) continue
    if (!expected || !/^[LRAPISFH]{1,3}$/.test(expected) || nodes.length !== 1) return null
    const label = readLabel(nodes[0]!, image, expected)
    if (!label) return null
    labels.push(label)
  }
  return labels
}

export function readScale(root: HTMLElement, image: DOMRect, expected: string, lengthPx: number) {
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)? (?:cm|mm|[µμu]m)$/.test(expected) || expected.length > 32) return null
  const el = root.querySelector<HTMLElement>('[data-png-scale-label]')
  const label = el && readLabel(el, image, expected)
  const nodes = root.querySelectorAll<HTMLElement>('[data-png-scale-mark]')
  if (!label || nodes.length !== 12) return null
  const marks: NonNullable<PresentedPngGuides['scale']>['marks'] = []
  for (const node of nodes) {
    const rect = node.getBoundingClientRect()
    if (!visible(node) || !within(rect, image) || (!marks.length && Math.abs(rect.width - lengthPx) > 0.01)) return null
    const color = guideColor(getComputedStyle(node).backgroundColor)
    if (!color) return null
    marks.push({ x: (rect.left - image.left) / image.width, y: (rect.top - image.top) / image.height,
      width: rect.width / image.width, height: rect.height / image.height, color })
  }
  return { label, marks }
}
