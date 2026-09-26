import { afterEach, describe, expect, it } from 'vitest'
import type { ViewerTabItem, WorkspaceReadyPayload } from '../../../types/viewer'
import { shouldRenderOnViewportReady } from './viewportReadyRender'

afterEach(() => document.body.replaceChildren())
function surface(key: string): WorkspaceReadyPayload {
  const element = document.createElement('div')
  element.dataset.activeRenderSurface = 'true'
  element.dataset.viewportKey = key
  document.body.append(element)
  return { element, viewportKey: key, viewportElements: { [key]: element } }
}
describe('late viewport mount recovery', () => {
  it.each(['CompareStack', 'Layout', '4D', 'MPR', 'PETCTFusion'] as const)('renders a missing %s pane when its surface mounts', viewType => {
    const key = 'pane'
    const tab = { viewType, compareViewIds: { [key]: 'view' }, viewportViewIds: { [key]: 'view' },
      fusionViewIds: { [key]: 'view' }, layoutSlots: [{ id: key, viewId: 'view', imageSrc: '' }] } as unknown as ViewerTabItem
    const payload = surface(key)
    expect(shouldRenderOnViewportReady(tab, payload, false)).toBe(true)
    expect(shouldRenderOnViewportReady(tab, payload, true)).toBe(false)
    payload.element!.remove()
    expect(shouldRenderOnViewportReady(tab, payload, false)).toBe(false)
  })
  it('does not resend the ready pane just because another pane is missing', () => {
    const tab = { viewType: 'CompareStack', compareViewIds: { 'compare-a': 'a', 'compare-b': 'b' },
      compareImages: { 'compare-a': 'slice:a:1', 'compare-b': '' } } as ViewerTabItem
    expect(shouldRenderOnViewportReady(tab, surface('compare-a'), false)).toBe(false)
    expect(shouldRenderOnViewportReady(tab, surface('compare-b'), false)).toBe(true)
  })
})
