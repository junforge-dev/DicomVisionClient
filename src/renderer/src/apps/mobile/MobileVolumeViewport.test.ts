import { registerPresentedExportPane } from '../../rendering/presentedExportFrame'
import { mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { STACK_OPERATION_PREFIX, VIEW_OPERATION_TYPES } from '@shared/viewerConstants'
import type { MobileViewportDrag } from './mobileViewportGesture'
import MobileVolumeViewport from './MobileVolumeViewport.vue'
import type { ViewerTabItem } from '../../types/viewer'

function createVolumeTab(): ViewerTabItem {
  return {
    activeTool: 'rotate3d',
    cornerInfo: { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] },
    imageSrc: 'blob:volume',
    key: 'volume-tab',
    orientation: { top: null, right: null, bottom: null, left: null, volumeQuaternion: null },
    pseudocolorPreset: 'bw',
    scaleBar: null,
    seriesId: 'series-1',
    seriesTitle: 'CT Demo',
    showCornerInfo: true,
    showScaleBar: true,
    sliceLabel: '',
    title: 'CT 3D',
    transformState: { rotationDegrees: 0, horFlip: false, verFlip: false, zoom: 1, offsetX: 0, offsetY: 0 },
    viewId: 'volume-view',
    viewType: '3D',
    windowLabel: 'WW 400 WL 40'
  } as ViewerTabItem
}

function mountVolumeViewport(activeOperation: string, canStartGesture = () => true) {
  return mount(MobileVolumeViewport, {
    props: {
      activeOperation,
      canStartGesture,
      activeTab: createVolumeTab()
    },
    global: {
      stubs: {
        VolumeView: {
          props: ['activeOperation', 'activeTab'],
          emits: ['pointerDown', 'pointerMove', 'pointerUp', 'pointerCancel', 'viewportClick'],
          template:
            '<div data-testid="volume-stage" data-viewport-key="volume" @pointerdown="$emit(\'pointerDown\', $event)" @pointermove="$emit(\'pointerMove\', $event)" @pointerup="$emit(\'pointerUp\', $event)" @pointercancel="$emit(\'pointerCancel\', $event)" @click="$emit(\'viewportClick\', \'volume\')"></div>'
        }
      }
    }
  })
}

function installStageRect(element: Element): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({})
    })
  })
}

async function dispatchPointerEvent(
  element: Element,
  type: string,
  init: { button?: number; clientX: number; clientY: number; isPrimary?: boolean; pointerId: number }
): Promise<void> {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    button: { value: init.button ?? 0 },
    clientX: { value: init.clientX },
    clientY: { value: init.clientY },
    isPrimary: { value: init.isPrimary ?? true },
    pointerId: { value: init.pointerId }
  })
  element.dispatchEvent(event)
  await nextTick()
}

describe('MobileVolumeViewport', () => {
  it.each(['pan', 'zoom', 'rotate3d', 'window'])('does not start a %s drag until the first actual displacement', async opType => {
    const wrapper = mountVolumeViewport(STACK_OPERATION_PREFIX + opType)
    const stage = wrapper.get('[data-testid="volume-stage"]').element
    installStageRect(stage)
    const point = { clientX: 30, clientY: 60, pointerId: 1 }
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointerdown', 'pointercancel']) {
      await dispatchPointerEvent(stage, type, point)
    }
    expect(wrapper.emitted('viewportDrag')).toBeUndefined()
    expect(wrapper.emitted('activeViewportChange')).toContainEqual(['volume'])
    // Some touch devices report the first displacement only on release.
    await dispatchPointerEvent(stage, 'pointerdown', point)
    await dispatchPointerEvent(stage, 'pointerup', { ...point, clientX: 32, clientY: 57 })
    const out = wrapper.emitted('viewportDrag')!.map(([event]) => event as MobileViewportDrag)
    expect(out[0]).toMatchObject({ phase: 'start', opType })
    if (opType === 'rotate3d') {
      expect(out[0]).toMatchObject({ canvasX: 30, canvasY: 60 })
      expect(out.at(-1)).toMatchObject({ phase: 'end', opType, canvasX: 32, canvasY: 57, interactionId: out[0].interactionId })
    } else {
      expect(out.at(-1)).toMatchObject({ phase: 'end', opType, deltaX: 2, deltaY: -3 })
    }
    wrapper.unmount()
  })

  it.each([1, 2])('discards %i held pointer(s) across a reconnect, even in the same tick', async fingers => {
    const online = ref(true)
    const wrapper = mountVolumeViewport('rotate3d', () => online.value)
    const stage = wrapper.get('[data-testid="volume-stage"]').element
    installStageRect(stage)
    const point = { clientX: 10, clientY: 15, pointerId: 1 }
    const second = { ...point, pointerId: 2, clientX: 60, isPrimary: false }
    await dispatchPointerEvent(stage, 'pointerdown', point)
    if (fingers === 2) await dispatchPointerEvent(stage, 'pointerdown', second)
    const before = wrapper.emitted('viewportDrag')?.length ?? 0
    online.value = false
    online.value = true
    await dispatchPointerEvent(stage, 'pointermove', { ...point, clientX: 22 })
    if (fingers === 2) await dispatchPointerEvent(stage, 'pointerup', second)
    await dispatchPointerEvent(stage, 'pointerup', { ...point, clientX: 22 })
    online.value = false
    await dispatchPointerEvent(stage, 'pointerdown', point)
    online.value = true
    await dispatchPointerEvent(stage, 'pointerup', { ...point, clientX: 23 })
    expect(wrapper.emitted('viewportDrag')?.length ?? 0).toBe(before)
    await dispatchPointerEvent(stage, 'pointerdown', point)
    await dispatchPointerEvent(stage, 'pointerup', { ...point, clientX: 25 })
    expect(wrapper.emitted('viewportDrag')?.at(-1)?.[0]).toMatchObject({ phase: 'end', opType: 'rotate3d', canvasX: 25 })
    wrapper.unmount()
  })

  it('ignores held fingers when the page is hidden before the pinch starts', async () => {
    const wrapper = mountVolumeViewport('rotate3d')
    const stage = wrapper.get('[data-testid="volume-stage"]').element
    installStageRect(stage)
    const first = { clientX: 10, clientY: 20, pointerId: 1 }
    const second = { ...first, pointerId: 2, clientX: 60, isPrimary: false }
    await dispatchPointerEvent(stage, 'pointerdown', first)
    await dispatchPointerEvent(stage, 'pointerdown', second)
    window.dispatchEvent(new Event('pagehide'))
    await dispatchPointerEvent(stage, 'pointermove', { ...second, clientX: 70 })
    await dispatchPointerEvent(stage, 'pointerup', first)
    await dispatchPointerEvent(stage, 'pointerup', second)
    expect(wrapper.emitted('viewportDrag')).toBeUndefined()
    wrapper.unmount()
  })

  it('ends a real rotation before zooming, then releases both contacts on cancel', async () => {
    const wrapper = mountVolumeViewport('rotate3d')
    const stage = wrapper.get('[data-testid="volume-stage"]').element
    installStageRect(stage)
    const first = { clientX: 10, clientY: 20, pointerId: 1 }
    const second = { ...first, pointerId: 2, clientX: 60, isPrimary: false }
    await dispatchPointerEvent(stage, 'pointerdown', first)
    await dispatchPointerEvent(stage, 'pointermove', { ...first, clientX: 20 })
    await dispatchPointerEvent(stage, 'pointerdown', second)
    await dispatchPointerEvent(stage, 'pointermove', { ...first, clientX: 12 })
    await dispatchPointerEvent(stage, 'pointermove', { ...second, clientX: 68 })
    await dispatchPointerEvent(stage, 'pointercancel', second)
    await dispatchPointerEvent(stage, 'pointermove', { ...first, clientX: 15 })
    await dispatchPointerEvent(stage, 'pointerup', first)
    const events = wrapper.emitted('viewportDrag')!.map(([event]) => event as MobileViewportDrag)
    expect(events.filter(e => e.phase !== 'move').map(e => [e.opType, e.phase])).toEqual([
      ['rotate3d', 'start'], ['rotate3d', 'end'], ['zoom', 'start'], ['zoom', 'end']
    ])
    expect(events[0]).toMatchObject({ canvasX: 10 })
    expect(events[2]).toMatchObject({ canvasX: 20, interactionId: events[0].interactionId })
    wrapper.unmount()
  })

  it.each(['pan', 'zoom'])('commits the full %s displacement including the final pointer position', async opType => {
    const wrapper = mountVolumeViewport(STACK_OPERATION_PREFIX + opType)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)
    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 30, clientY: 60, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 38, clientY: 42, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 44, clientY: 37, pointerId: 1 })
    expect(wrapper.emitted('viewportDrag')?.at(-1)?.[0]).toMatchObject({ phase: 'end', opType, deltaX: 14, deltaY: -23 })
    wrapper.unmount()
  })

  it.each([
    { opType: 'pan', x1: 34, x2: 74, deltaX: 14, deltaY: 0 },
    { opType: 'zoom', x1: 6, x2: 74, deltaX: 0, deltaY: -Math.log(68 / 40) * 100 / 3.2 }
  ])('locks a two-finger $opType gesture to one interaction', async ({ opType, x1, x2, deltaX, deltaY }) => {
    const wrapper = mountVolumeViewport(STACK_OPERATION_PREFIX + 'rotate3d')
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)
    for (const [type, a, b] of [['pointerdown', 20, 60], ['pointermove', x1, x2], ['pointerup', x1, x2]] as const) {
      await dispatchPointerEvent(stage.element, type, { clientX: a, clientY: 40, pointerId: 1 })
      await dispatchPointerEvent(stage.element, type, { clientX: b, clientY: 40, pointerId: 2, isPrimary: false })
    }
    const events = wrapper.emitted('viewportDrag')!.map(([event]) => event as { phase: string; opType: string })
    expect(events.every(event => event.opType === opType)).toBe(true)
    expect(events.filter(event => event.phase === 'start').map(event => event.opType)).toEqual([opType])
    const last = events.at(-1) as { phase: string; opType: string; deltaY: number }
    expect(last).toMatchObject({ phase: 'end', opType, deltaX })
    expect(last.deltaY).toBeCloseTo(deltaY, 9)
    if (opType === 'zoom') {
      expect(last).toMatchObject({ canvasHeight: 100, canvasWidth: 100, anchorX: 40, anchorY: 40 })
    }
    wrapper.unmount()
  })

  it('waits for the second finger on each undecided horizontal pan step', async () => {
    const wrapper = mountVolumeViewport(STACK_OPERATION_PREFIX + 'rotate3d')
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)
    for (const [type, dx] of [['pointerdown', 0], ['pointermove', 5], ['pointermove', 10], ['pointerup', 10]] as const) {
      await dispatchPointerEvent(stage.element, type, { clientX: 20 + dx, clientY: 40, pointerId: 1 })
      await dispatchPointerEvent(stage.element, type, { clientX: 60 + dx, clientY: 40, pointerId: 2, isPrimary: false })
    }
    expect(wrapper.emitted('viewportDrag')!.at(-1)![0]).toMatchObject({ phase: 'end', opType: 'pan', deltaX: 10, deltaY: 0 })
    wrapper.unmount()
  })

  it.each(['pan', 'rotate3d', 'volumeClip:inside'])('abandons %s when the source view changes under a finger', async opType => {
    const wrapper = mountVolumeViewport(STACK_OPERATION_PREFIX + opType)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)
    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 20, clientY: 20, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 70, clientY: 20, pointerId: 1 })
    const count = wrapper.emitted('viewportDrag')?.length ?? 0
    await wrapper.setProps({ activeTab: { ...createVolumeTab(), key: 'other', viewId: 'other' } })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 70, clientY: 80, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 20, clientY: 80, pointerId: 1 })
    expect(wrapper.emitted('viewportDrag')?.length ?? 0).toBe(count)
    expect(wrapper.emitted('volumeClip')).toBeUndefined()
    wrapper.unmount()
  })

  it('emits one-finger 3D rotate canvas coordinates without mobile sensitivity scaling', async () => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.rotate3d}`)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)

    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 10, clientY: 10, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 50, clientY: 30, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 70, clientY: 60, pointerId: 1 })

    const payloads = wrapper.emitted('viewportDrag')?.map(([payload]) => payload as {
      phase: string
      opType: string
      deltaX?: number
      deltaY?: number
      viewportKey?: string
      canvasX?: number
      canvasY?: number
      canvasWidth?: number
      canvasHeight?: number
      interactionId?: string
    }) ?? []
    const rotatePayloads = payloads.filter((payload) => payload.opType === VIEW_OPERATION_TYPES.rotate3d)
    const interactionIds = rotatePayloads.map((payload) => payload.interactionId)
    expect(interactionIds.every((interactionId) => typeof interactionId === 'string' && interactionId.length > 0)).toBe(true)
    expect(new Set(interactionIds).size).toBe(1)
    expect(rotatePayloads.at(-2)).toMatchObject({
      phase: 'move',
      deltaX: 0.7,
      deltaY: 0.6,
      canvasX: 70,
      canvasY: 60,
      canvasWidth: 100,
      canvasHeight: 100,
      interactionId: interactionIds[0]
    })
    expect(rotatePayloads.at(-1)).toMatchObject({
      phase: 'end',
      canvasX: 70,
      canvasY: 60,
      interactionId: interactionIds[0]
    })
  })

  it.each([
    ['unchanged', 50, 100, [50]],
    ['changed on release', 70, 100, [50, 70]],
    ['back to the start', 10, 100, [50, 10]],
    ['resized before release', 50, 120, [50, 50]]
  ] as const)('flushes only distinct rotation positions when %s', async (_label, releaseX, width, xs) => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.rotate3d}`)
    const stage = wrapper.get('[data-testid="volume-stage"]').element
    installStageRect(stage)
    await dispatchPointerEvent(stage, 'pointerdown', { clientX: 10, clientY: 10, pointerId: 1 })
    await dispatchPointerEvent(stage, 'pointermove', { clientX: 50, clientY: 10, pointerId: 1 })
    await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()))
    expect(wrapper.emitted('viewportDrag')).toHaveLength(2)
    Object.defineProperty(stage, 'getBoundingClientRect', {
      configurable: true, value: () => ({ left: 0, top: 0, width, height: 100 })
    })
    await dispatchPointerEvent(stage, 'pointerup', { clientX: releaseX, clientY: 10, pointerId: 1 })
    const out = wrapper.emitted('viewportDrag')?.map(([event]) => event as MobileViewportDrag) ?? []
    expect(out.filter(e => e.phase === 'move').map(e => e.canvasX)).toEqual(xs)
    expect(out.at(-1)).toMatchObject({ phase: 'end', canvasX: releaseX, canvasWidth: width, interactionId: out[0].interactionId })
    wrapper.unmount()
  })

  it('does not lose a coalesced rotation or suppress the same location in a later gesture', async () => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.rotate3d}`)
    const stage = wrapper.get('[data-testid="volume-stage"]').element
    installStageRect(stage)
    for (const pointerId of [1, 2]) {
      await dispatchPointerEvent(stage, 'pointerdown', { clientX: 10, clientY: 10, pointerId })
      await dispatchPointerEvent(stage, 'pointermove', { clientX: 50, clientY: 10, pointerId })
      await dispatchPointerEvent(stage, 'pointerup', { clientX: 50, clientY: 10, pointerId })
    }
    const out = wrapper.emitted('viewportDrag')?.map(([event]) => event as MobileViewportDrag) ?? []
    expect(out.map(e => e.phase)).toEqual(['start', 'move', 'end', 'start', 'move', 'end'])
    expect(out[1].interactionId).not.toBe(out[4].interactionId)
    wrapper.unmount()
  })

  it('keeps explicit 3D zoom deltas at full strength', async () => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.zoom}`)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)

    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 10, clientY: 10, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 50, clientY: 30, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 50, clientY: 30, pointerId: 1 })

    expect(wrapper.emitted('viewportDrag')).toContainEqual([
      { deltaX: 40, deltaY: 20, opType: VIEW_OPERATION_TYPES.zoom, phase: 'move', viewportKey: 'volume' }
    ])
  })

  it('resumes one-finger 3D rotation after a pinch ends with one finger still active', async () => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}${VIEW_OPERATION_TYPES.rotate3d}`)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)

    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 10, clientY: 10, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 30, clientY: 10, pointerId: 2, isPrimary: false })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 50, clientY: 10, pointerId: 2, isPrimary: false })
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 50, clientY: 10, pointerId: 2, isPrimary: false })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 25, clientY: 25, pointerId: 1 })
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 25, clientY: 25, pointerId: 1 })

    const payloads = wrapper.emitted('viewportDrag')?.map(([payload]) => payload as {
      phase: string
      opType: string
      canvasX?: number
      canvasY?: number
      interactionId?: string
    }) ?? []
    const rotatePayloads = payloads.filter((payload) => payload.opType === VIEW_OPERATION_TYPES.rotate3d)
    const rotateStarts = rotatePayloads.filter((payload) => payload.phase === 'start')

    expect(rotateStarts).toHaveLength(1)
    expect(rotateStarts[0]).toMatchObject({ canvasX: 10, canvasY: 10 })
    expect(rotateStarts[0].interactionId).toBeTruthy()
    expect(rotatePayloads).toContainEqual(expect.objectContaining({
      phase: 'move',
      canvasX: 25,
      canvasY: 25,
      interactionId: rotateStarts[0].interactionId
    }))
    expect(rotatePayloads.at(-1)).toMatchObject({
      phase: 'end',
      canvasX: 25,
      canvasY: 25,
      interactionId: rotateStarts[0].interactionId
    })
  })

  it('keeps a gesture invalid after a different camera is briefly presented under the same frame ID', async () => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}volumeClip:inside`)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)
    let token = 'a'.repeat(64)
    const remove = registerPresentedExportPane({
      matches: (id, key) => id === 'volume-view' && key === 'volume',
      readIdentity: () => ({ mode: 'remote', frameId: 'f', dataVersion: 'data', volumeClipToken: token }),
      read: () => null, readNumericCorners: () => null
    })
    try {
      for (const changed of [false, true]) {
        await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 20, clientY: 20, pointerId: 11 })
        if (changed) token = 'b'.repeat(64)
        await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 80, clientY: 25, pointerId: 11 })
        token = 'a'.repeat(64)
        await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 65, clientY: 70, pointerId: 11 })
        await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 25, clientY: 65, pointerId: 11 })
      }
      expect(wrapper.emitted('volumeClip')?.[0]?.[0]).toMatchObject({ origin: { token, frameId: 'f' } })
      expect(wrapper.emitted('volumeClip')?.[1]?.[0]).toMatchObject({ origin: null })
    } finally {
      remove()
      wrapper.unmount()
    }
  })

  it('submits a closed freeform volume clip polygon with one-finger drawing', async () => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}volumeClip:inside`)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)

    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 20, clientY: 20, pointerId: 11 })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 80, clientY: 25, pointerId: 11 })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 65, clientY: 70, pointerId: 11 })
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 25, clientY: 65, pointerId: 11 })

    const payload = wrapper.emitted('volumeClip')?.[0]?.[0] as {
      mode: string
      points: Array<{ x: number; y: number }>
      viewportKey: string
    }
    expect(payload).toMatchObject({ mode: 'inside', viewportKey: 'volume' })
    expect(payload.points.length).toBeGreaterThanOrEqual(5)
    expect(payload.points.at(-1)).toEqual(payload.points[0])
    expect(wrapper.emitted('viewportDrag')).toBeUndefined()
  })

  it('simplifies dense mobile volume clip freeform points before submitting', async () => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}volumeClip:inside`)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)

    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 80, clientY: 50, pointerId: 12 })
    for (let index = 1; index <= 360; index += 1) {
      const radians = (index / 360) * Math.PI * 2
      await dispatchPointerEvent(stage.element, 'pointermove', {
        clientX: 50 + Math.cos(radians) * 30,
        clientY: 50 + Math.sin(radians) * 30,
        pointerId: 12
      })
    }
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 80, clientY: 50, pointerId: 12 })

    const payload = wrapper.emitted('volumeClip')?.[0]?.[0] as {
      points: Array<{ x: number; y: number }>
    }
    expect(payload.points.length).toBeLessThanOrEqual(241)
    expect(payload.points.length).toBeGreaterThan(8)
    expect(payload.points.at(-1)).toEqual(payload.points[0])
  })

  it('cancels mobile volume clip drawing when a second finger touches', async () => {
    const wrapper = mountVolumeViewport(`${STACK_OPERATION_PREFIX}volumeClip:outside`)
    const stage = wrapper.get('[data-testid="volume-stage"]')
    installStageRect(stage.element)

    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 20, clientY: 20, pointerId: 21 })
    await dispatchPointerEvent(stage.element, 'pointermove', { clientX: 80, clientY: 25, pointerId: 21 })
    await dispatchPointerEvent(stage.element, 'pointerdown', { clientX: 30, clientY: 30, pointerId: 22, isPrimary: false })
    await dispatchPointerEvent(stage.element, 'pointerup', { clientX: 65, clientY: 70, pointerId: 21 })

    expect(wrapper.emitted('volumeClip')).toBeUndefined()
  })
})
