// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { createInstallProgressReader, installProgressRequest, progressForFrame } from './managedInstallProgress'
import { LocalAiHost } from './localAi'
import { LOCAL_AI_IPC } from '../shared/localAi'

const prefix = 'DICOMVISION_INSTALL '
const id = '70d0d023-3ffb-4031-84ee-33a19c2562a2'

it('accepts just the tool and a canonical random UUID', () => {
  expect(installProgressRequest(['nodules', id])).toEqual({tool:'nodules', id})
  for (const args of [[], ['bad', id], ['nodules', id + '/'], ['nodules', '/path'], ['nodules', id, 0]])
    expect(() => installProgressRequest(args)).toThrow('local_ai_unavailable')
})

it('recovers on the next newline, never accepting the tail of an oversized line or arbitrary stderr', () => {
  const emit = vi.fn(), read = createInstallProgressReader(emit)
  const feed = (s: string) => read(Buffer.from(s))
  feed('X'.repeat(1000000))
  feed(prefix + '{"stage":"repair"}\nTraceback: /private/path\n')
  feed(prefix + '{"stage":"python","received":')
  feed('0,"total":234}\r\n')
  for (const body of ['null','{}','[]','{','{"stage":"evil"}','{"stage":"verification","message":"/private"}',
    '{"stage":"repair","__proto__":{}}','{"stage":"repair","received":-1}','{"stage":"repair","total":"20"}',
    '{"stage":"repair","total":1e309}','{"stage":"repair","received":1.5}','{"stage":"repair","received":5,"total":4}'])
    feed(prefix + body + '\n')
  feed(prefix + '{"stage":"download-mirror","received":4}\n' + prefix + '{"stage":"unpacking"}\n')
  expect(emit.mock.calls).toEqual([[{stage:'python',received:0,total:234}], [{stage:'download-mirror',received:4}], [{stage:'unpacking'}]])
})

it('passes all supported stage-only records across arbitrary byte boundaries', () => {
  const emit = vi.fn(), read = createInstallProgressReader(emit)
  const stages = ['bootstrap','python','environment','dependencies','dependencies-mirror','model-nodules',
    'model-297','pyradiomics','verification','repair','unpacking','download-mirror']
  for (const stage of stages)
    for (const byte of Buffer.from(prefix + JSON.stringify({stage}) + '\n')) read(Buffer.from([byte]))
  expect(emit.mock.calls).toEqual(stages.map(stage => [{stage}]))
})

it('bounds bursts and resumes without accepting a partial line from the previous window', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  try {
    const emit = vi.fn(), read = createInstallProgressReader(emit)
    read(Buffer.from((prefix + '{"stage":"python"}\n').repeat(10000) + 'partial'))
    expect(emit.mock.calls.length).toBeGreaterThan(0)
    expect(emit.mock.calls.length).toBeLessThanOrEqual(64)
    emit.mockClear()
    clock.mockReturnValue(1500)
    read(Buffer.from(prefix + '{"stage":"repair"}\n' + prefix + '{"stage":"verification"}\n'))
    expect(emit.mock.calls).toEqual([[{stage:'verification'}]])
  } finally { clock.mockRestore() }
})

it.each(['reload','replace','revoke','cancel'])('stops progress on %s even if the sender lives', async race => {
  const host = new LocalAiHost(), frame = {url:'http://localhost:5173/',send:vi.fn()}
  const sender = {mainFrame:frame,isDestroyed:()=>false}, event = {sender,senderFrame:frame}
  host.registerRenderer(sender,frame.url)
  const origin = 'http://127.0.0.1:8100'
  host.markReady(host.beginOwned(origin))
  const controller = new AbortController()
  const pending = host.configureEnvironment(event, origin, [], {signal:controller.signal,
    pick:async (_, check) => {
      const send = progressForFrame(frame, id, check, () => controller.abort())
      send({stage:'repair'})
      if (race === 'reload') host.rendererNavigated(sender)
      if (race === 'replace') sender.mainFrame = {...frame,send:vi.fn()}
      if (race === 'revoke') host.revoke()
      if (race === 'cancel') controller.abort()
      send({stage:'verification'})
      return null
    }, stop:vi.fn(), save:vi.fn(), launch:vi.fn()
  })
  if (race === 'revoke') await expect(pending).rejects.toThrow('local_ai_unavailable')
  else expect(await pending).toBe(false)
  expect(frame.send.mock.calls).toEqual([[`${LOCAL_AI_IPC.progress}:${id}`,{stage:'repair'}]])
  expect(controller.signal.aborted).toBe(true)
})
