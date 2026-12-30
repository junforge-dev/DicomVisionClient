import { expect, it } from 'vitest'
import { throwIfAborted } from './abort'

it('supports missing and pending signals', () => {
  throwIfAborted()
  throwIfAborted(new AbortController().signal)
})

it('reports cancellation even without a reason or throwIfAborted', () => {
  const signal = { aborted: true } as AbortSignal
  expect(() => throwIfAborted(signal)).toThrow(expect.objectContaining({ name: 'AbortError' }))
})

it('preserves the reason on newer signals', () => {
  const controller = new AbortController()
  const reason = new Error('closed')
  controller.abort(reason)
  expect(() => throwIfAborted(controller.signal)).toThrow(reason)
})
