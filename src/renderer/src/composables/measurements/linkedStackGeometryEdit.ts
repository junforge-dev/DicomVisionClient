import type { MeasurementDraft, MeasurementDraftPoint as Point, MeasurementOverlay } from '../../types/viewer'

export type LinkedShapeDraft = MeasurementDraft & { labelPosition?: Point; labelMoveToken?: string }

function centroid(points: Point[]): Point {
  const sum = points.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 })
  return { x: sum.x / points.length, y: sum.y / points.length }
}

export function captureLinkedGeometryEdit(viewport: HTMLElement, viewId: string, source: string,
  viewportKey: string, record: MeasurementOverlay) {
  const token = record.labelMoveToken
  const canvas = viewport.querySelector<HTMLCanvasElement>('canvas.viewer-numeric-slice')
  const card = Array.from(viewport.querySelectorAll<HTMLElement>('[data-measurement-label]')).find(node =>
    node.dataset.measurementLabel === record.measurementId && node.dataset.labelFrameToken === token)
  if (!token || !record.points.length || !card || canvas?.dataset.viewId !== viewId) return null
  const box = card.getBoundingClientRect(), frame = canvas.getBoundingClientRect()
  if (!frame.width || !frame.height || !box.width || !box.height) return null
  const start = { x: (box.left - frame.left) / frame.width, y: (box.top - frame.top) / frame.height }
  if (![start.x, start.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return null
  const center = centroid(record.points)
  return { viewId, source, viewportKey, token, id: record.measurementId, start,
    labelPosition(points: Point[]) {
      const next = centroid(points)
      return { x: start.x + (next.x - center.x), y: start.y + (next.y - center.y) }
    } }
}
