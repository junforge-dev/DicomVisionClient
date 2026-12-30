import { effectScope, ref, shallowRef } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerPresentedExportPane, type PresentedFrameIdentity } from '../../../rendering/presentedExportFrame'
import type { FolderSeriesItem } from '../../../types/viewer'
import { useKeySliceNavigation } from './useKeySliceNavigation'

const dataVersion = 'volume::' + '1'.repeat(64)
const row = { seriesId: 's', dataVersion, instanceCount: 16, folderPath: '.', sourceRevision: 'batch' }
const target = { key: 'stack', viewType: 'Stack' as const, viewId: 'v', seriesId: 's' }
const receipt = { seriesId: 's', index: 11, total: 16, dataVersion, sopInstanceUid: '2.25.12' }

function setup() {
  const scope = effectScope()
  const series = ref<FolderSeriesItem[]>([{ ...row }])
  const active = ref({ ...target })
  const frame = shallowRef<PresentedFrameIdentity | null>(null)
  const requested = vi.fn<() => number | undefined>(() => undefined)
  const warn = vi.fn()
  const owner = ref('A')
  const identify = vi.fn(async () => ({ ...receipt }))
  const open = vi.fn(async () => { active.value = { ...target } })
  const detach = registerPresentedExportPane({
    matches: (id, key) => id === 'v' && key === 'single',
    readIdentity: () => frame.value, read: () => null, readNumericCorners: () => null
  })
  function paint(index: number, uid = '2.25.' + (index + 1)) {
    frame.value = {
      mode: 'remote', frameId: 'frame-' + index, dataVersion,
      stackSource: { index, total: 16, sopInstanceUid: uid }
    }
  }
  const jump = vi.fn((_delta: number) => paint(11))
  const { openKeySlice: load, cancelKeySlice } = scope.run(() => useKeySliceNavigation({
    series, active, owner: () => owner.value, identify, open, requested, jump, warn
  }))!
  const click = (custom?: () => Promise<boolean>) => load('s', 11, dataVersion, custom)
  const end = () => { scope.stop(); detach() }
  cleanup.push(end)
  return { end, click, load, paint, open, jump, warn, identify, owner, series, active, requested, cancelKeySlice }
}

const cleanup: Array<() => void> = []
afterEach(() => {
  cleanup.splice(0).forEach(end => end())
  vi.useRealTimers()
})

describe('key slice navigation', () => {
  it('waits for the real first paint after opening and jumps relative to its original index', async () => {
    const t = setup()
    t.active.value.key = 'different'
    const pending = t.click()
    await flushPromises()
    expect(t.open).toHaveBeenCalledOnce()
    expect(t.jump).not.toHaveBeenCalled()
    t.paint(8)
    await pending
    expect(t.jump).toHaveBeenCalledWith(3)
    expect(t.warn).not.toHaveBeenCalled()
  })

  it('allows a custom open and only uses a pending numeric layer as scroll origin', async () => {
    const t = setup()
    t.requested.mockReturnValue(13)
    const pending = t.click(async () => true)
    await flushPromises()
    expect(t.jump).not.toHaveBeenCalled()
    t.paint(6)
    await pending
    expect(t.open).not.toHaveBeenCalled()
    expect(t.jump).toHaveBeenCalledWith(-2)
    expect(t.warn).not.toHaveBeenCalled()
  })

  it.each(['epoch', 'tab', 'replacement', 'view', 'wheel', 'pointerdown', 'input', 'slider', 'dispose'])(
    'does not jump after an interruption even on returning (%s)', async change => {
      const t = setup()
      const pending = t.click()
      await flushPromises()
      if (change === 'epoch') { t.owner.value = 'B'; t.owner.value = 'A' }
      else if (change === 'tab') { t.active.value.key = 'other'; t.active.value.key = 'stack' }
      else if (change === 'view') { t.active.value.viewId = 'other'; t.active.value.viewId = 'v' }
      else if (change === 'replacement') {
        t.series.value[0]!.sourceRevision = 'changed'
        t.series.value[0]!.sourceRevision = 'batch'
      } else if (change === 'slider') t.cancelKeySlice()
      else if (change === 'dispose') t.end()
      else window.dispatchEvent(new Event(change))
      t.paint(0)
      await pending
      expect(t.jump).not.toHaveBeenCalled()
      expect(t.warn).not.toHaveBeenCalled()
    }
  )

  it('never acts on an obsolete check even if it completes after the latest one', async () => {
    const t = setup()
    let release!: (identity: typeof receipt) => void
    t.identify.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const late = t.click()
    t.paint(8)
    await t.click()
    release(receipt)
    await late
    expect(t.open).toHaveBeenCalledOnce()
    expect(t.jump).toHaveBeenCalledOnce()
  })

  it.each([{ dataVersion: '' }, { seriesId: 'other' }, { index: 9 }, { total: 17 }, { sopInstanceUid: '' }])(
    'refuses incomplete or mismatched identity %j', async diff => {
      const t = setup()
      t.identify.mockResolvedValue({ ...receipt, ...diff })
      t.paint(6)
      await t.click()
      expect(t.open).not.toHaveBeenCalled()
      expect(t.jump).not.toHaveBeenCalled()
      expect(t.warn).toHaveBeenCalledOnce()
    }
  )

  it('does not clamp stale ordinals or issue reads for a different local source', async () => {
    const t = setup()
    await t.load('s', 16, dataVersion)
    await t.load('s', -1, dataVersion)
    await t.load('s', 0, 'volume::' + '2'.repeat(64))
    expect(t.identify).not.toHaveBeenCalled()
    expect(t.open).not.toHaveBeenCalled()
  })

  it('does not scroll when the server refuses the current registration or lacks the check', async () => {
    const t = setup()
    t.identify.mockRejectedValue(new Error('409'))
    t.paint(1)
    await t.click()
    expect(t.jump).not.toHaveBeenCalled()
    expect(t.warn).toHaveBeenCalledOnce()
  })

  it('warns if the displayed target differs from the verified SOP', async () => {
    const t = setup()
    t.paint(11, '2.25.99')
    await t.click()
    expect(t.jump).not.toHaveBeenCalled()
    expect(t.warn).toHaveBeenCalledOnce()
  })

  it('does not guess a starting slice on a timeout', async () => {
    vi.useFakeTimers()
    const t = setup()
    const pending = t.click()
    await vi.advanceTimersByTimeAsync(10_001)
    await pending
    expect(t.jump).not.toHaveBeenCalled()
    expect(t.warn).toHaveBeenCalledOnce()
  })
})
