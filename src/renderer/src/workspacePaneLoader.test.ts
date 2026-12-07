import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspacePaneLoader } from './workspacePaneLoader'

afterEach(() => document.head.querySelectorAll('link').forEach(link => link.remove()))

function style(name: string) {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = name
  document.head.appendChild(link)
  return link
}

it('waits for all of its missing styles before importing again; ignores unrelated styles', async () => {
  const other = style('other.css')
  const load = vi.fn(async () => ({ default: 'pane' })).mockImplementationOnce(async () => {
    style('one.css'); style('two.css')
    throw new Error('CSS preload failed')
  })
  const pane = createWorkspacePaneLoader(load)
  await pane.load()
  expect(pane.state.value).toBe('failed')
  const recovering = pane.load()
  await pane.load()
  expect(load).toHaveBeenCalledTimes(1)
  for (const name of ['one.css','two.css']) {
    expect(pane.component.value).toBeNull()
    const link = document.head.querySelector<HTMLLinkElement>(`link[href="${name}"]`)!
    Object.defineProperty(link,'sheet',{value:{}})
    link.dispatchEvent(new Event('load'))
    await Promise.resolve()
  }
  await recovering
  expect(pane.component.value).toBe('pane')
  expect(other.isConnected).toBe(true)
  expect(load).toHaveBeenCalledTimes(2)
})

it('does not claim readiness on a load event without an attached sheet', async () => {
  const load = vi.fn(async () => { style('missing.css'); throw new Error('failed') })
  const pane = createWorkspacePaneLoader(load)
  await pane.load()
  const retry = pane.load()
  document.head.querySelector('link')!.dispatchEvent(new Event('load'))
  await retry
  expect(pane.state.value).toBe('failed')
  expect(load).toHaveBeenCalledTimes(1)
})

it('repairs an errored link even if the browser assigned it a sheet object', async () => {
  const load = vi.fn(async () => ({ default: 'pane' })).mockImplementationOnce(async () => {
    const link = style('critical.css')
    Object.defineProperty(link,'sheet',{value:{}})
    await Promise.resolve()
    link.dispatchEvent(new Event('error'))
    throw new Error('Unable to preload CSS')
  })
  const pane = createWorkspacePaneLoader(load)
  await pane.load()
  const failedLink = document.head.querySelector('link')!
  const retry = pane.load()
  const next = document.head.querySelector('link')!
  expect(next).not.toBe(failedLink)
  Object.defineProperty(next,'sheet',{value:{}})
  next.dispatchEvent(new Event('load'))
  await retry
  expect(pane.component.value).toBe('pane')
})

it('stops after two explicit retries on a persistently rejected module', async () => {
  const load = vi.fn(async () => { throw new Error('module unavailable') })
  const pane = createWorkspacePaneLoader(load)
  for (let i = 0; i < 5; i++) await pane.load()
  expect(load).toHaveBeenCalledTimes(3)
  expect(pane.state.value).toBe('exhausted')
  expect(pane.component.value).toBeNull()
})
