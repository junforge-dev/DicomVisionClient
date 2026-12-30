import { computed, effectScope, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { invalidateApiSession } from '../../../services/apiBase'
import { resetWorkspaceIdentityForTest } from '../../../services/workspaceIdentity'
import { useVerifiedSliceStar } from './useVerifiedSliceStar'

const dataVersion = 'volume::' + '1'.repeat(64)
const row = { seriesId: 'one', dataVersion, folderPath: '.', instanceCount: 16, sourceRevision: 'A' }
const receipt = { seriesId: row.seriesId, index: 10, total: 16, dataVersion, sopInstanceUid: '2.25.11' }
const displayed = { ...row, sliceIndex: receipt.index, sopInstanceUid: receipt.sopInstanceUid }
const cleanup: Array<() => void> = []
afterEach(() => {
  cleanup.splice(0).forEach(fn => fn())
  resetWorkspaceIdentityForTest()
})

function setup() {
  const scope = effectScope()
  cleanup.push(() => scope.stop())
  const series = ref([{ ...row }])
  const tab = ref('stack')
  const warn = vi.fn()
  const identify = vi.fn(async () => ({ ...receipt }))
  const isSliceStarred = vi.fn(() => false)
  const toggleSliceStar = vi.fn(() => true)
  const verified = scope.run(() => useVerifiedSliceStar({
    series: () => series.value, tabKey: () => tab.value,
    identify, isSliceStarred, toggleSliceStar, warn
  }))!
  const tap = () => verified.toggleVerifiedStar(displayed)
  return { ...verified, tap, series, tab, warn, identify, isSliceStarred, toggleSliceStar, scope }
}

describe('verified key slice addition', () => {
  it('reports a cancellable pending mark only on the clicked source and index', async () => {
    const t = setup()
    const busy = computed(() => t.isCheckingStar(displayed))
    expect(busy.value).toBe(false)
    const pending = t.tap()
    expect(busy.value).toBe(true)
    expect(t.isCheckingStar(null)).toBe(false)
    expect(t.isCheckingStar({ ...displayed, seriesId: 'other' })).toBe(false)
    expect(t.isCheckingStar({ ...displayed, sliceIndex: 0 })).toBe(false)
    expect(t.isCheckingMontageStar(row, displayed.sliceIndex)).toBe(true)
    await pending
    expect(busy.value).toBe(false)
    const again = t.tap()
    expect(busy.value).toBe(true)
    void t.tap()
    expect(busy.value).toBe(false)
    await again
  })

  it('binds the click to the presented SOP and index even while scrolling', async () => {
    const t = setup()
    const source = { ...displayed }
    const first = t.toggleVerifiedStar(source)
    Object.assign(source, { sliceIndex: 14, sopInstanceUid: '2.25.15' })
    await first
    expect(t.identify).toHaveBeenCalledWith(row.seriesId, 10, dataVersion, expect.objectContaining({ signal: expect.anything() }))
    expect(t.toggleSliceStar).toHaveBeenCalledWith(row, 10)
    expect(t.warn).not.toHaveBeenCalled()
  })

  it.each([
    { sopInstanceUid: '2.25.12' }, { sopInstanceUid: '' }, { index: 9 },
    { dataVersion: 'volume::' + 'a'.repeat(64) }, { seriesId: 'other' }, { total: 15 }
  ])('rejects a different or incomplete identity %o', async change => {
    const t = setup()
    t.identify.mockResolvedValueOnce({ ...receipt, ...change })
    await t.tap()
    expect(t.toggleSliceStar).not.toHaveBeenCalled()
    expect(t.warn).toHaveBeenCalledOnce()
  })

  it('rejects ambiguous originals and failed checks without deleting existing marks offline', async () => {
    const t = setup()
    t.identify.mockRejectedValue(new Error('409'))
    await t.tap()
    expect(t.toggleSliceStar).not.toHaveBeenCalled()
    t.isSliceStarred.mockReturnValue(true)
    await t.tap()
    expect(t.identify).toHaveBeenCalledOnce()
    expect(t.toggleSliceStar).toHaveBeenCalledWith(displayed, displayed.sliceIndex)
    expect(t.warn).toHaveBeenCalledOnce()
  })

  it('does not remove a mark that appeared in a different window during the check', async () => {
    const t = setup()
    const pending = t.tap()
    t.isSliceStarred.mockReturnValue(true)
    await pending
    expect(t.toggleSliceStar).not.toHaveBeenCalled()
    expect(t.warn).not.toHaveBeenCalled()
  })

  it('cancels the second click and a late reply cannot displace a third request', async () => {
    const t = setup()
    let resolve!: (value: typeof receipt) => void
    t.identify.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    const first = t.tap()
    await t.tap()
    const third = t.tap()
    resolve({ ...receipt, sopInstanceUid: '2.25.1' })
    await Promise.all([first, third])
    expect(t.identify).toHaveBeenCalledTimes(2)
    expect(t.toggleSliceStar).toHaveBeenCalledOnce()
    expect(t.warn).not.toHaveBeenCalled()
  })

  it.each(['series', 'revision', 'tab', 'session', 'workspace', 'closed'])('drops a late reply after %s changes', async kind => {
    const t = setup()
    const pending = t.tap()
    if (kind === 'series') {
      t.series.value = []
      t.series.value = [{ ...row }]
    } else if (kind === 'revision') {
      t.series.value[0].sourceRevision = 'B'
      t.series.value[0].sourceRevision = 'A'
    } else if (kind === 'tab') {
      t.tab.value = 'other'
      t.tab.value = 'stack'
    } else if (kind === 'session') invalidateApiSession()
    else if (kind === 'workspace') resetWorkspaceIdentityForTest('new-workspace')
    else t.scope.stop()
    await pending
    expect(t.toggleSliceStar).not.toHaveBeenCalled()
    expect(t.warn).not.toHaveBeenCalled()
  })

  it('checks only the requested tile, without requiring a SOP from the image endpoint', async () => {
    const t = setup()
    expect(t.identify).not.toHaveBeenCalled()
    await t.toggleVerifiedMontageStar(row, 10)
    expect(t.identify).toHaveBeenCalledOnce()
    expect(t.toggleSliceStar).toHaveBeenCalledWith(row, 10)
  })
})
