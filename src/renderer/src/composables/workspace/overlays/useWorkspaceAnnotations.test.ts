import { effectScope, ref, shallowRef } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { ViewerTabItem } from '../../../types/viewer'
import { rejectAnnotationEdit } from '../../annotations/annotationEditor'
import { useWorkspaceAnnotations } from './useWorkspaceAnnotations'

const committed = {
  annotationId: 'previous', toolType: 'arrow' as const, points: [{ x: .75, y: .8 }, { x: .85, y: .8 }],
  size: 'md' as const, color: '#00ffff', text: 'Retained'
}

function page(viewType: ViewerTabItem['viewType'] = 'Stack') {
  const scope = effectScope()
  const activeTab = shallowRef({ key: 'one', viewType, viewId: 'v', imageSrc: 'slice:v:first',
    annotations: [committed], sliceLabel: '1 / 3' } as ViewerTabItem)
  const commit = vi.fn()
  const editor = scope.run(() => useWorkspaceAnnotations({
    activeOperation: ref('annotate:arrow'), activeTab, activeViewportKey: ref('single'),
    emitAnnotationOperation: commit, setActiveViewport: vi.fn()
  }))!
  const host = document.createElement('div')
  host.className = 'viewer-viewport'
  host.setPointerCapture = vi.fn()
  host.hasPointerCapture = () => false
  const image = host.appendChild(document.createElement('img'))
  image.className = 'viewer-image viewer-image-buffer'
  image.getBoundingClientRect = () => new DOMRect(30, 0, 50, 50)
  const canvas = host.appendChild(document.createElement('canvas'))
  canvas.className = 'viewer-numeric-slice'
  canvas.width = 1200
  canvas.height = 900
  canvas.getBoundingClientRect = () => new DOMRect(10, 20, 400, 300)
  const event = (x: number) => ({
    target: canvas, currentTarget: host, button: 0, pointerId: 1, isPrimary: true, preventDefault: vi.fn(),
    clientX: x, clientY: 95
  } as unknown as PointerEvent)
  function draw() {
    expect(editor.handleAnnotationPointerDown(event(110), 'single')).toBe(true)
    editor.handleAnnotationPointerMove(event(310))
    expect(editor.handleAnnotationPointerUp(event(310))).toBe(true)
  }
  return { activeTab, commit, draw, editor, event, close: () => scope.stop() }
}

describe('annotation input on a numeric canvas', () => {
  it.each(['create', 'edit'])('cancels the entire %s gesture if a second touch takes over', kind => {
    const p = page()
    const { editor } = p
    try {
      const start = kind === 'edit' ? { ...p.event(310), clientY: 260 } as PointerEvent : p.event(110)
      expect(editor.handleAnnotationPointerDown(start, 'single')).toBe(true)
      editor.handleAnnotationPointerMove(p.event(260))
      expect(editor.getDraftAnnotation('single')).toBeTruthy()
      if (kind === 'edit') expect(editor.getDraftAnnotation('single')?.annotationId).toBe('previous')
      expect(editor.handleAnnotationPointerCancel()).toBe(true)
      expect(editor.getDraftAnnotation('single')).toBeNull()
      expect(editor.handleAnnotationPointerUp(p.event(260))).toBe(false)
      expect(p.commit).not.toHaveBeenCalled()
      expect(editor.getAnnotations('single')).toEqual([committed])
      p.draw()
      expect(p.commit).toHaveBeenCalledOnce()
    } finally { p.close() }
  })

  it('filters retained MPR annotations in the list used for display and hit testing', () => {
    const p = page('MPR')
    try {
      const old = { ...committed, sliceIndex: 0 }
      const shared = { ...old, annotationId: 'across', scope: 'series' as const }
      p.activeTab.value = { ...p.activeTab.value, viewportAnnotations: { 'mpr-cor': [old, shared] },
        viewportSliceLabels: { 'mpr-cor': '2 / 3' } }
      expect(p.editor.getAnnotations('mpr-cor')).toEqual([shared])
      p.activeTab.value = { ...p.activeTab.value, viewportSliceLabels: { 'mpr-cor': '1 / 3' } }
      expect(p.editor.getAnnotations('mpr-cor')).toEqual([old, shared])
    } finally { p.close() }
  })

  it.each(['Stack', 'PET', 'MPR', 'PETCTFusion'] as const)('maps logical points at 3x density and ignores the inactive raster in %s', kind => {
    const p = page(kind)
    try {
      p.draw()
      expect(p.commit).toHaveBeenCalledWith(expect.objectContaining({
        points: [{ x: .25, y: .25 }, { x: .75, y: .25 }], actionType: 'end', toolType: 'arrow'
      }))
    } finally { p.close() }
  })

  it('does not hide a confirmed arrow when deletion was rejected or delayed', () => {
    const p = page()
    try {
      p.editor.handleAnnotationDelete({ viewportKey: 'single', annotationId: committed.annotationId })
      expect(p.commit).toHaveBeenCalledOnce()
      expect(p.editor.getAnnotations('single')).toEqual([committed])
      p.activeTab.value = { ...p.activeTab.value, annotations: [] }
      expect(p.editor.getAnnotations('single')).toEqual([])
    } finally { p.close() }
  })

  it('clears only the editor whose operation was rejected', () => {
    const p = page()
    try {
      p.draw()
      const id = p.editor.getDraftAnnotation('single')!.annotationId!
      rejectAnnotationEdit('other', 'single', id)
      rejectAnnotationEdit('v', 'single', 'other')
      expect(p.editor.getDraftAnnotation('single')?.annotationId).toBe(id)
      rejectAnnotationEdit('v', 'single', id)
      expect(p.editor.getDraftAnnotation('single')).toBeNull()
    } finally { p.close() }
  })

  it('does not apply a delayed text edit from an old layer even after returning to it', () => {
    const p = page()
    try {
      p.draw()
      const annotationId = p.editor.getDraftAnnotation('single')!.annotationId!
      const previous = p.activeTab.value
      p.activeTab.value = { ...previous, sliceLabel: '2 / 3', imageSrc: 'slice:v:next' }
      expect(p.editor.getDraftAnnotation('single')).toBeNull()
      p.editor.handleAnnotationTextUpdate({ viewportKey: 'single', annotationId, text: 'Wrong layer' })
      p.activeTab.value = previous
      p.editor.handleAnnotationTextUpdate({ viewportKey: 'single', annotationId, text: 'Late' })
      expect(p.commit).toHaveBeenCalledOnce()
    } finally { p.close() }
  })
})

describe('remote annotation typing', () => {
  function edit() {
    const p = page()
    p.activeTab.value = { ...p.activeTab.value, imageSrc: 'blob:bound-to-this-layer' }
    p.draw()
    const id = p.editor.getDraftAnnotation('single')!.annotationId!
    const input = document.createElement('input')
    const editor = document.createElement('div')
    editor.dataset.annotationUiRoot = ''
    editor.append(input)
    document.body.append(editor)
    input.focus()
    return {
      ...p, input, id,
      type: (text: string) => p.editor.handleAnnotationTextUpdate({ viewportKey: 'single', annotationId: id, text }),
      dispose: () => { p.close(); editor.remove() }
    }
  }

  it.each(['outside', 'enter', 'change', 'blur', 'wheel'])('sends the entire label once on %s', action => {
    const p = edit()
    try {
      p.type('j')
      p.type('jie')
      p.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }))
      p.input.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      expect(p.commit).toHaveBeenCalledOnce() // The original arrow
      p.type('结节 21')
      expect(p.editor.getDraftAnnotation('single')?.text).toBe('结节 21')
      expect(p.commit).toHaveBeenCalledOnce()
      if (action === 'enter') p.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
      if (action === 'outside') document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      if (action === 'change') p.input.dispatchEvent(new Event('change'))
      if (action === 'blur') p.input.blur()
      if (action === 'wheel') document.body.dispatchEvent(new Event('wheel'))
      expect(p.commit).toHaveBeenCalledTimes(2)
      expect(p.commit).toHaveBeenLastCalledWith(expect.objectContaining({ annotationId: p.id, text: '结节 21' }))
      p.input.blur()
      expect(p.commit).toHaveBeenCalledTimes(2)
    } finally { p.dispose() }
  })

  it.each(['layer', 'tab', 'rejected', 'deleted', 'unmount'])('never replays after %s changes the selection', action => {
    const p = edit()
    try {
      p.type('discard')
      const original = p.activeTab.value
      if (action === 'layer') p.activeTab.value = { ...original, imageSrc: 'blob:other', sliceLabel: '2 / 3' }
      if (action === 'tab') p.activeTab.value = { ...original, key: 'another', viewId: 'v2' }
      if (action === 'rejected') rejectAnnotationEdit('v', 'single', p.id)
      if (action === 'deleted') p.editor.deleteSelectedAnnotation()
      if (action === 'unmount') p.close()
      p.activeTab.value = original
      p.input.blur()
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      expect(p.commit).toHaveBeenCalledTimes(action === 'deleted' ? 2 : 1)
      expect(p.commit).not.toHaveBeenCalledWith(expect.objectContaining({ text: 'discard' }))
    } finally { p.dispose() }
  })

  it('continues to save changes immediately on a local numeric layer', () => {
    const p = page()
    try {
      p.draw()
      p.editor.handleAnnotationTextUpdate({
        viewportKey: 'single', annotationId: p.editor.getDraftAnnotation('single')!.annotationId!, text: 'Numeric'
      })
      expect(p.commit).toHaveBeenCalledTimes(2)
      expect(p.commit).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Numeric' }))
    } finally { p.close() }
  })

  it('discards a pending text event after a separate style edit has saved the full draft', () => {
    const p = edit()
    try {
      p.type('before')
      p.editor.handleAnnotationColorUpdate({ viewportKey: 'single', annotationId: p.id, color: '#fff000' })
      p.input.blur()
      expect(p.commit).toHaveBeenCalledTimes(2)
      expect(p.commit).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'before', color: '#fff000' }))
    } finally { p.dispose() }
  })
})
