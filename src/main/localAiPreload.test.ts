import { expect, it, vi } from 'vitest'
import { LOCAL_AI_IPC, type LocalAiDesktopBridge } from '../shared/localAi'

const { exposed, invoke, on, off } = vi.hoisted(() => ({
  exposed: new Map<string, unknown>(), invoke: vi.fn(), on: vi.fn(), off: vi.fn()
}))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (key: string, value: unknown) => exposed.set(key, value) },
  ipcRenderer: { invoke, on, off }, webUtils: {}
}))

it('exposes the nodule installer without forwarding renderer paths and scopes its cancel', async () => {
  await import('../preload/index')
  const bridge = exposed.get('localAi') as LocalAiDesktopBridge
  expect((exposed.get('viewerApi') as {localAi: LocalAiDesktopBridge}).localAi).toBe(bridge)
  await Reflect.apply(bridge.installNodules!, bridge, ['/not/an/installer'])
  expect(invoke).toHaveBeenLastCalledWith(LOCAL_AI_IPC.installNodules)
  await bridge.cancelManagedInstall!('nodules')
  expect(invoke).toHaveBeenLastCalledWith(LOCAL_AI_IPC.cancelInstall, 'nodules')
  await bridge.cancelManagedInstall!()
  expect(invoke).toHaveBeenLastCalledWith(LOCAL_AI_IPC.cancelInstall)
})

it('isolates callbacks per invocation, drops late and malformed events, and unsubscribes on failure', async () => {
  await import('../preload/index')
  const bridge = exposed.get('localAi') as LocalAiDesktopBridge
  let finish!: (ok:boolean) => void, fail!: (err:Error) => void
  invoke.mockReturnValueOnce(new Promise<boolean>(r => {finish=r}))
    .mockReturnValueOnce(new Promise<boolean>((_,r) => {fail=r}))
  const a = vi.fn(), b = vi.fn()
  const first = bridge.installWithProgress!('nodules',a), second = bridge.installWithProgress!('radiomics',b)
  const requests = invoke.mock.calls.slice(-2)
  const listeners = requests.map(([channel,tool,id]) => {
    expect(channel).toBe(LOCAL_AI_IPC.installWithProgress)
    expect(['nodules','radiomics']).toContain(tool)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    return on.mock.calls.find(([key]) => key === LOCAL_AI_IPC.progress + ':' + id)!
  })
  expect(requests[0][2]).not.toBe(requests[1][2])
  const payload = {stage:'model-nodules',received:123}
  listeners[0][1]({}, {...payload,url:'private'})
  listeners[0][1]({}, payload)
  expect(a.mock.calls).toEqual([[payload]])
  expect(a.mock.calls[0][0]).not.toBe(payload)
  expect(b).not.toHaveBeenCalled()
  await bridge.cancelManagedInstall!('nodules')
  listeners[0][1]({}, payload)
  listeners[1][1]({}, {stage:'repair'})
  expect(a).toHaveBeenCalledTimes(1)
  expect(b.mock.calls).toEqual([[{stage:'repair'}]])
  finish(false); fail(new Error('failed'))
  expect(await first).toBe(false)
  await expect(second).rejects.toThrow('failed')
  for (const [key,fn] of listeners) {
    expect(off).toHaveBeenCalledWith(key,fn)
    fn({},payload)
  }
  expect(b).toHaveBeenCalledTimes(1)
})
