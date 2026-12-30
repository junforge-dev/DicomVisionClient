import { vi } from 'vitest'
import * as renderer from '../../../rendering/slice/renderer'
import ViewerNumericSlice from './ViewerNumericSlice.vue'

// Exercise the real requestAnimationFrame callback and its cancellation.
// jsdom has no GPU or canvas dimensions of its own.
export const numericCanvasStage = {
  inheritAttrs: false,
  props: ['imageSrc'],
  components: { ViewerNumericSlice },
  template: '<ViewerNumericSlice :source="imageSrc" />'
}

export function mockCanvasPaint() {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 512, 512))
  return vi.spyOn(renderer, 'drawSlice').mockReturnValue('Canvas2D')
}
