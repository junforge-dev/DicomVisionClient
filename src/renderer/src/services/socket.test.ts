import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { imagingModeController } from '../rendering/modes/imagingMode'
import { submitMprSegmentation, emitCheckedDrawing, emitViewHover, emitViewOperation, emitViewOperationWithAck, onMeasurementDraft, offMeasurementDraft } from './socket'
import { registerPresentedExportPane } from '../rendering/presentedExportFrame'
import { bindInitialViewWithAck, bindView, bindViewSilentlyWithAck, connectSocket, requestInitialStackFrame, supportsConditionalFirstFrame } from './socket'

type Bound = (event: { viewId: string; bindingId?: number; success?: boolean; message?: string; opType?: string }) => void
const listeners = vi.hoisted(() => new Set<Bound>())
const greeting = vi.hoisted(() => vi.fn())
const transport = vi.hoisted(() => ({
  on: (event: string, listener: Bound) => event === 'connected' ? greeting(listener) : listeners.add(listener),
  off: (_event: 'view_bound', listener: Bound) => listeners.delete(listener),
  id: 'session',
  io: { engine: {}, on: vi.fn() },
  connected: true,
  disconnect: vi.fn(),
  timeout: vi.fn().mockReturnThis(),
  emit: vi.fn()
}))

vi.mock('socket.io-client', () => ({ io: () => transport }))
vi.mock('./workspaceIdentity', () => ({ getWorkspaceId: () => 'test-workspace', usesSessionWorkspace: () => false }))

describe('initial view subscription', () => {
  beforeEach(() => {
    listeners.clear()
    transport.connected = true
    transport.id = 'session'
    transport.io.engine = {}
    transport.emit.mockReset()
    transport.timeout.mockClear()
    greeting.mockClear()
    connectSocket('test')
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    expect(listeners.size).toBe(0)
  })

  it.each(['rotate3d', 'reset', 'volumeConfig', 'pan', 'zoom', 'volumeClip'] as const)(
    'never buffers a remote %s command until the next connection', async opType => {
      const command = { viewId: 'volume', opType }
      transport.connected = false
      emitViewOperation(command)
      expect(transport.emit).not.toHaveBeenCalled()
      await expect(emitViewOperationWithAck(command)).resolves.toBe(false)
      expect(transport.emit).not.toHaveBeenCalled()
      transport.connected = true
      emitViewOperation(command)
      expect(transport.emit).toHaveBeenCalledExactlyOnceWith('view_operation', expect.objectContaining(command))
    }
  )

  it('ignores an outstanding setting reply from the previous socket session', async () => {
    const sent = emitViewOperationWithAck({ viewId: 'v', opType: 'surfaceConfig' })
    transport.id = 'replacement'
    transport.emit.mock.calls[0][2](null, { ok: true })
    await expect(sent).resolves.toBe(false)
  })

  it('does not queue disconnected hover reads or deliver an ACK to another connection', () => {
    const done = vi.fn()
    const point = { viewId: 'a', x: .1, y: .2 }
    transport.connected = false
    expect(emitViewHover(point, done)).toBe(false)
    expect(transport.emit).not.toHaveBeenCalled()
    transport.connected = true
    expect(emitViewHover(point, done)).toBe(true)
    const ack = transport.emit.mock.calls[0][2]
    transport.id = 'next'
    ack()
    expect(done).not.toHaveBeenCalled()
    emitViewHover(point, done)
    transport.emit.mock.calls[1][2]()
    expect(done).toHaveBeenCalledTimes(1)
  })

  it.each(['pseudocolor', 'fusionConfig'] as const)('only requests a receipt on guarded %s changes', opType => {
    const op = { viewId: 'pet', opType, pseudocolorPreset: 'rainbow' }
    const done = vi.fn()
    emitViewOperation(op)
    expect(transport.timeout).not.toHaveBeenCalled()
    emitViewOperation(op, undefined, done)
    transport.emit.mock.lastCall![2](null, { ok: true, mprRevision: 3 })
    expect(done).toHaveBeenCalledExactlyOnceWith(3)
    transport.connected = false
    emitViewOperation(op, undefined, done)
    expect(done).toHaveBeenLastCalledWith(false)
    expect(transport.emit).toHaveBeenCalledTimes(2)
  })

  it('requests a revision on guarded scrolls only, without queuing them across reconnection', () => {
    const scroll = { viewId: 'sag', opType: 'scroll', delta: 1 } as const
    const done = vi.fn()
    emitViewOperation({ ...scroll, viewId: 'stack' })
    expect(transport.timeout).not.toHaveBeenCalled()
    emitViewOperation(scroll, undefined, done)
    const old = transport.emit.mock.lastCall![2]
    transport.id = 'next'
    old(null, { ok: true, mprRevision: 3 })
    expect(done).not.toHaveBeenCalled()
    emitViewOperation(scroll, undefined, done)
    transport.emit.mock.lastCall![2](null, { ok: true, mprRevision: 4 })
    expect(done).toHaveBeenCalledExactlyOnceWith(4)
    transport.connected = false
    emitViewOperation(scroll, undefined, done)
    expect(done).toHaveBeenLastCalledWith(false)
    expect(transport.emit).toHaveBeenCalledTimes(3)
  })

  it('reads the applied slab revision only from this connection and never buffers a disconnected drag', () => {
    const end = { viewId: 'sag', opType: 'mprMipConfig', actionType: 'end', mprMipConfig: { enabled: false } } as const
    const done = vi.fn()
    emitViewOperation({ ...end, actionType: 'move' })
    expect(transport.timeout).not.toHaveBeenCalled()
    emitViewOperation(end, undefined, done)
    const oldReply = transport.emit.mock.lastCall![2]
    transport.id = 'new'
    oldReply(null, { ok: true, mprRevision: 7 })
    expect(done).not.toHaveBeenCalled()
    emitViewOperation(end, undefined, done)
    transport.emit.mock.lastCall![2](null, { ok: true, mprRevision: 0 })
    expect(done).toHaveBeenCalledExactlyOnceWith(0)
    emitViewOperation(end, undefined, done)
    transport.emit.mock.lastCall![2](null, { ok: true })
    expect(done).toHaveBeenLastCalledWith(null)
    const sent = transport.emit.mock.calls.length
    transport.connected = false
    emitViewOperation({ ...end, actionType: 'move' })
    emitViewOperation(end, undefined, done)
    expect(done).toHaveBeenLastCalledWith(false)
    expect(transport.emit).toHaveBeenCalledTimes(sent)
  })

  it.each([
    { ok: false }, { ok: true, mprRevision: -1 }, { ok: true, mprRevision: 3.5 }, { ok: true, mprRevision: '5' }, undefined
  ])('asks for a slab refresh instead of accepting a failed or untrusted acknowledgement %j', reply => {
    const done = vi.fn()
    emitViewOperation({ viewId: 'ax', opType: 'mprMipConfig', actionType: 'end' }, undefined, done)
    transport.emit.mock.lastCall![2](reply ? null : new Error('timeout'), reply)
    expect(done).toHaveBeenCalledExactlyOnceWith(false)
  })

  it('accepts only a checked volume stroke and never replays one after reconnect', async () => {
    const token = 'a'.repeat(64)
    const clip = { viewId: '3d', opType: 'volumeClip', subOpType: 'outside', volumeClipToken: token,
      points: [{ x: .3, y: .4 }, { x: .4, y: .3 }, { x: .7, y: .6 }] } as const
    const send = () => emitViewOperationWithAck({ ...clip, points: [...clip.points] })
    transport.connected = false
    expect(await send()).toBe(false)
    expect(transport.emit).not.toHaveBeenCalled()
    transport.connected = true
    for (const reply of [{ ok: true }, { ok: false, volumeClipToken: token }, { ok: true, volumeClipToken: 'b'.repeat(64) }]) {
      transport.emit.mockImplementationOnce((_event, _wire, cb) => cb(null, reply))
      expect(await send()).toBe(false)
    }
    transport.emit.mockImplementationOnce((_event, _wire, cb) => cb(null, { ok: true, volumeClipToken: token }))
    expect(await send()).toBe(true)
    expect(transport.emit).toHaveBeenCalledWith('view_operation', expect.objectContaining(clip), expect.any(Function))
    transport.emit.mockImplementationOnce((_event, _wire, cb) => {
      transport.id = 'next'
      cb(null, { ok: true, volumeClipToken: token })
    })
    expect(await send()).toBe(false)
  })

  const save = { viewId: 'fusion', opType: 'fusionRegistration', subOpType: 'save',
    expectedRegistration: { translateRowMm: 3, translateColMm: -2, rotationDegrees: 1 } } as const
  it.each([
    [{ ok: true, registrationChecked: true }, true],
    [{ ok: false, registrationChecked: true }, false],
    [{ ok: true }, false],
    [{ registrationChecked: true }, false],
    [undefined, false]
  ] as const)('waits for an explicitly checked registration save (%j)', async (ack, expected) => {
    transport.emit.mockImplementationOnce((_event, _wire, cb) => cb(null, ack))
    expect(await emitViewOperationWithAck(save)).toBe(expected)
    expect(transport.emit).toHaveBeenCalledWith('view_operation', expect.objectContaining(save), expect.any(Function))
  })
  it('does not queue a save offline or accept an acknowledgement on a new connection', async () => {
    transport.emit.mockImplementation((_event, _wire, cb) => {
      transport.id = 'other-session'
      cb(null, { ok: true, registrationChecked: true })
    })
    transport.connected = false
    expect(await emitViewOperationWithAck(save)).toBe(false)
    expect(transport.emit).not.toHaveBeenCalled()
    transport.connected = true
    expect(await emitViewOperationWithAck(save)).toBe(false)
  })

  it('does not buffer an alignment gesture, reset, or manual toggle across a disconnect', () => {
    transport.connected = false
    for (const actionType of ['start', 'move', 'end'] as const) {
      emitViewOperation({ viewId: 'overlay', opType: 'fusionRegistration', actionType, subOpType: 'translate' })
    }
    emitViewOperation({ viewId: 'overlay', opType: 'fusionRegistration', subOpType: 'reset' })
    emitViewOperation({ viewId: 'overlay', opType: 'fusionConfig', fusionManualRegistration: false })
    expect(transport.emit).not.toHaveBeenCalled()
    transport.connected = true
    emitViewOperation({ viewId: 'overlay', opType: 'fusionConfig', fusionManualRegistration: false })
    expect(transport.emit).toHaveBeenCalledTimes(1)
  })

  it('does not buffer a registration load offline or report acceptance without an explicit reply', async () => {
    const load = { viewId: 'overlay', opType: 'fusionRegistration', subOpType: 'load', fusionRegistrationFile: {} } as const
    transport.connected = false
    expect(await emitViewOperationWithAck(load)).toBe(false)
    expect(transport.emit).not.toHaveBeenCalled()
    transport.connected = true
    for (const reply of [undefined, { ok: false }, { ok: true }]) {
      transport.emit.mockImplementationOnce((_event, _wire, cb) => cb(null, reply))
      expect(await emitViewOperationWithAck(load)).toBe(reply?.ok === true)
    }
  })

  it('binds MPR edits to the presented volume and observes only the final reply', async () => {
    const edit = { viewId: 'r1', opType: 'mprSegmentation', expectedSegmentationDataVersion: 'volume::' + 'a'.repeat(64) } as const
    const move = { ...edit, actionType: 'move' } as const
    const end = { ...edit, actionType: 'end' } as const
    await submitMprSegmentation(move)
    expect(transport.emit).toHaveBeenCalledExactlyOnceWith('view_operation', expect.objectContaining(move))
    for (const code of ['invalid-region-geometry', 'invalid-threshold-range', 'stale-interaction', 'segmentation-intensity-mismatch']) {
      transport.emit.mockImplementationOnce((_event, _wire, cb) => cb(null, { ok: false, code }))
      await expect(submitMprSegmentation(end)).resolves.toBe(code)
      expect(transport.emit).toHaveBeenLastCalledWith('view_operation', expect.objectContaining(end), expect.any(Function))
    }
    for (const response of [undefined, { ok: false, code: 'raw path to a file' }]) {
      transport.emit.mockImplementationOnce((_event, _wire, cb) => cb(null, response))
      await expect(submitMprSegmentation(end)).resolves.toBe('unconfirmed')
    }
    transport.emit.mockImplementationOnce((_event, _wire, cb) => cb(null, { ok: true }))
    await expect(submitMprSegmentation(end)).resolves.toBe('applied')
    transport.emit.mockClear()
    const delayed = submitMprSegmentation(end)
    transport.id = 'second'
    transport.emit.mock.calls[0][2](null, { ok: true })
    await expect(delayed).resolves.toBe('unconfirmed')
    transport.emit.mockClear()
    transport.connected = false
    await submitMprSegmentation(move)
    await expect(submitMprSegmentation(end)).resolves.toBe('unconfirmed')
    expect(transport.emit).not.toHaveBeenCalled()
  })

  it('guards standalone PET operation acknowledgements and never replays on reconnect', () => {
    const op = {
      opType: 'petConfig', viewId: 'standalone', expectedPetUnit: 'SUVbw',
      expectedDataVersion: 'visible', petWindowMin: -1, petWindowMax: 12
    } as const
    const rejected = vi.fn()
    transport.emit.mockImplementationOnce((_event, _op, cb) => cb(null, { ok: false, code: 'window-source-changed' }))
    emitViewOperation(op, rejected)
    expect(rejected).toHaveBeenCalledOnce()
    expect(transport.emit).toHaveBeenCalledWith('view_operation', expect.objectContaining(op), expect.any(Function))
    transport.connected = false
    emitViewOperation(op, rejected)
    expect(rejected).toHaveBeenCalledTimes(2)
    expect(transport.emit).toHaveBeenCalledTimes(1)
  })

  it('observes the guarded window result without waiting on moves or buffering disconnected operations', () => {
    const op = { viewId: 'window', opType: 'window', expectedWindowDomain: '0', expectedDataVersion: 'v' } as const
    const rejected = vi.fn()
    emitViewOperation({ ...op, actionType: 'move', x: 3 })
    expect(transport.emit).toHaveBeenLastCalledWith('view_operation', expect.objectContaining({ ...op, x: 3 }))
    for (const reply of [{ ok: true }, { ok: false, code: 'window-superseded' }]) {
      transport.emit.mockImplementationOnce((_event, _op, cb) => cb(null, reply))
      emitViewOperation(op, rejected)
    }
    expect(rejected).not.toHaveBeenCalled()
    transport.emit.mockImplementationOnce((_event, _op, cb) =>
      cb(null, { ok: false, code: 'window-source-changed', message: 'raw-file-name' }))
    emitViewOperation(op, rejected)
    expect(rejected).toHaveBeenCalledExactlyOnceWith()
    transport.connected = false
    transport.emit.mockClear()
    emitViewOperation(op, rejected)
    expect(rejected).toHaveBeenCalledTimes(2)
    expect(transport.emit).not.toHaveBeenCalled()
  })

  it('only delivers draft labels from the checked, visibly presented frame', () => {
    const received = vi.fn()
    const remove = registerPresentedExportPane({
      matches: (view, key) => view === 'v' && key === 'single',
      readIdentity: () => ({ mode: 'remote', frameId: 'draw-2', dataVersion: 'dataset', supportsFrameCheck: true }),
      read: () => null, readNumericCorners: () => null
    })
    try {
      onMeasurementDraft(received)
      onMeasurementDraft(received)
      const good = { viewId: 'v', viewportKey: 'single', frameId: 'draw-2', toolType: 'rect', labelLines: ['320 HU'] }
      for (const listener of listeners) {
        for (const data of [{ ...good, frameId: undefined }, { ...good, frameId: 'old' },
          { ...good, viewId: 'elsewhere' }, { ...good, viewportKey: 'other' }, good]) listener(data)
      }
      expect(received).toHaveBeenCalledTimes(1)
      expect(received).toHaveBeenCalledWith(good)
    } finally { offMeasurementDraft(received); remove() }
  })

  it.each([
    [{ ok: true, frameId: 'start' }, 'accepted'],
    [{ ok: true, frameId: 'other' }, 'unconfirmed'],
    [{ ok: true }, 'unconfirmed'],
    [undefined, 'unconfirmed'],
    [{ ok: false, code: 'displayed-frame-changed' }, 'changed']
  ] as const)('requires the drawing acknowledgement to echo the original frame (%j)', async (reply, result) => {
    transport.emit.mockImplementationOnce((_event, _wire, ack) => ack(null, reply))
    const response = await emitCheckedDrawing({ viewId: 'v', opType: 'measurement', actionType: 'end' }, 'start')
    expect(response).toBe(result)
    expect(transport.emit).toHaveBeenCalledWith('view_operation', expect.objectContaining({ viewId: 'v', expectedFrameId: 'start' }), expect.any(Function))
  })

  it('never buffers a remote drawing while disconnected or accepts a reply from a replaced session', async () => {
    const operation = { viewId: 'v', opType: 'annotation', actionType: 'end' } as const
    transport.connected = false
    expect(await emitCheckedDrawing(operation, 'start')).toBe('unconfirmed')
    transport.connected = true
    expect(await emitCheckedDrawing(operation, '  ')).toBe('unconfirmed')
    expect(transport.emit).not.toHaveBeenCalled()
    transport.emit.mockImplementationOnce((_event, _wire, ack) => {
      transport.id = 'other-session'
      ack(null, { ok: true, frameId: 'start' })
    })
    expect(await emitCheckedDrawing(operation, 'start')).toBe('unconfirmed')
  })

  it('accepts a conditional first frame only on the announcing session and engine', () => {
    const announce = greeting.mock.calls[0][0]
    const payload = { sid: 'session', capabilities: ['slice-v1', 'conditional-first-frame-v1'] }
    expect(supportsConditionalFirstFrame()).toBe(false)
    announce({ sid: 'session', capabilities: ['slice-v1'] })
    expect(supportsConditionalFirstFrame()).toBe(false)
    announce({ ...payload, sid: 'previous' })
    expect(supportsConditionalFirstFrame()).toBe(false)
    announce({ ...payload, capabilities: 'conditional-first-frame-v1' })
    expect(supportsConditionalFirstFrame()).toBe(false)
    announce(payload)
    expect(supportsConditionalFirstFrame()).toBe(true)
    transport.connected = false
    expect(supportsConditionalFirstFrame()).toBe(false)
    transport.connected = true
    transport.id = 'next'
    expect(supportsConditionalFirstFrame()).toBe(false)
    transport.id = 'session'
    transport.io.engine = {}
    expect(supportsConditionalFirstFrame()).toBe(false)
  })

  it.each([
    { response: { ok: true }, bound: true },
    { response: { ok: false }, bound: false }
  ])('does not repeat an explicit initial reply $response', async ({ response, bound }) => {
    transport.emit.mockImplementationOnce((_event, _payload, acknowledge) => acknowledge(null, response))
    await expect(bindInitialViewWithAck('initial', () => true)).resolves.toBe(bound)
    expect(transport.emit).toHaveBeenCalledTimes(1)
  })

  it('can confirm a lost ACK from the matching view_bound event without a retry', async () => {
    const result = bindInitialViewWithAck('initial', () => true)
    const [, { bindingId }, ack] = transport.emit.mock.calls[0]
    expect(bindingId).toEqual(expect.any(Number))
    for (const listener of listeners) listener({ viewId: 'initial', bindingId })
    // A timeout delivered later must not trigger another silent subscription.
    ack(new Error('timeout'))
    await expect(result).resolves.toBe(true)
    expect(transport.emit).toHaveBeenCalledTimes(1)
  })

  it('detaches the event listener if the transport cannot send', async () => {
    transport.emit.mockImplementationOnce(() => { throw new Error('socket closed') })
    await expect(bindInitialViewWithAck('initial', () => true)).rejects.toThrow('socket closed')
  })

  it('ignores uncorrelated events and cannot confirm a different opening of the same view', async () => {
    const first = bindInitialViewWithAck('A', () => true)
    const second = bindInitialViewWithAck('A', () => true)
    const [, { bindingId }, reject] = transport.emit.mock.calls[0]
    const [, later, accept] = transport.emit.mock.calls[1]
    for (const listener of listeners) {
      listener({ viewId: 'A' })
      listener({ viewId: 'B', bindingId })
      listener({ viewId: 'A', bindingId: later.bindingId })
    }
    reject(null, { ok: false })
    accept(null, { ok: false })
    await expect(Promise.all([first, second])).resolves.toEqual([false, true])
  })

  it('rejects a matched event after a connection change and detaches the listener', async () => {
    const result = bindInitialViewWithAck('A', () => true)
    const [, { bindingId }, ack] = transport.emit.mock.calls[0]
    transport.io.engine = {}
    for (const listener of listeners) listener({ viewId: 'A', bindingId })
    ack(new Error('timeout'))
    await expect(result).resolves.toBe(false)
    expect(transport.emit).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('shares the original timeout across one silent retry (recovered: %s)', async recovered => {
    vi.useFakeTimers()
    transport.emit.mockImplementation((_event, _payload, acknowledge) => {
      if (transport.emit.mock.calls.length === 2 && recovered) acknowledge(null, { ok: true })
      else setTimeout(() => acknowledge(new Error('timeout')), transport.timeout.mock.lastCall![0])
    })
    const result = bindInitialViewWithAck('initial', () => true)
    await vi.advanceTimersByTimeAsync(3000)
    await expect(result).resolves.toBe(recovered)
    expect(transport.emit).toHaveBeenCalledTimes(2)
    expect(transport.timeout.mock.calls).toEqual([[1500], [1500]])
    for (const [event, payload] of transport.emit.mock.calls) {
      expect(event).toBe('bind_view')
      expect(payload).toEqual(expect.objectContaining({ viewId: 'initial', render: false }))
      expect(payload).toEqual(transport.emit.mock.calls[0][1])
    }
  })

  it.each([undefined, {}])('retries an unrecognized acknowledgement %s once', async response => {
    transport.emit.mockImplementationOnce((_event, _payload, ack) => ack(null, response))
      .mockImplementationOnce((_event, _payload, ack) => ack(null, { ok: true }))
    await expect(bindInitialViewWithAck('initial', () => true)).resolves.toBe(true)
    expect(transport.emit).toHaveBeenCalledTimes(2)
  })

  it.each(['closed', 'disconnected', 'new session', 'new engine', 'mode changed', 'expired'])('does not retry if %s', async reason => {
    vi.useFakeTimers()
    const numeric = vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
    let finish!: (error: Error) => void
    transport.emit.mockImplementationOnce((_event, _payload, ack) => { finish = ack })
    let active = true
    const result = bindInitialViewWithAck('initial', () => active)
    if (reason === 'closed') active = false
    if (reason === 'disconnected') transport.connected = false
    if (reason === 'new session') transport.id = 'other'
    if (reason === 'new engine') transport.io.engine = {}
    if (reason === 'mode changed') numeric.mockReturnValue(false)
    if (reason === 'expired') await vi.advanceTimersByTimeAsync(3001)
    finish(new Error('timeout'))
    await expect(result).resolves.toBe(false)
    expect(transport.emit).toHaveBeenCalledTimes(1)
  })

  it('does not accept a retry from a previous connection', async () => {
    transport.emit.mockImplementationOnce((_event, _payload, ack) => ack(null))
      .mockImplementationOnce((_event, _payload, ack) => {
        transport.id = 'reconnected'
        ack(null, { ok: true })
      })
    await expect(bindInitialViewWithAck('initial', () => true)).resolves.toBe(false)
    expect(transport.emit).toHaveBeenCalledTimes(2)
  })

  it.each([
    { error: null, response: { ok: true }, bound: true },
    { error: null, response: { ok: false }, bound: false },
    { error: null, response: undefined, bound: false },
    { error: new Error('timeout'), response: undefined, bound: false }
  ])('requires a positive acknowledgement for $response (error: $error)', async ({ error, response, bound }) => {
    transport.emit.mockImplementationOnce((_event, _payload, acknowledge) => acknowledge(error, response))
    await expect(bindViewSilentlyWithAck('initial')).resolves.toBe(bound)
    expect(transport.emit).toHaveBeenCalledTimes(1)
    expect(transport.timeout).toHaveBeenCalledExactlyOnceWith(3000)
  })

  it.each(['accepted', 'timeout', 'unsupported', 'reconnect', 'switched mode'])(
    'uses the socket size response only for the current connection (%s)', async reason => {
      const mode = vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
      const size = { width: 400, height: 500 }
      const result = requestInitialStackFrame('stack', size)
      const [event, payload, reply] = transport.emit.mock.calls[0]
      expect(event).toBe('set_view_size')
      expect(payload).toMatchObject({ viewId: 'stack', opType: 'setSize', size, sliceProtocol: 'slice-v1' })
      if (reason === 'reconnect') transport.io.engine = {}
      if (reason === 'switched mode') mode.mockReturnValue(false)
      reply(reason === 'timeout' ? new Error('timeout') : null, reason === 'unsupported' ? { ok: false } : undefined)
      await expect(result).resolves.toBe(reason === 'accepted')
    })

  it.each(['shared', 'legacy', 'disconnected', 'changed mode', 'new session', 'new engine', 'late'] as const)(
    'shares the opening HTTP render only on the same remote reconnect (%s)', state => {
      const mode = vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
      const resume = vi.fn()
      bindView('a', 'webp', 'always', resume)
      const [event, payload, acknowledge] = transport.emit.mock.calls[0]
      expect(event).toBe('bind_view')
      expect(payload).toMatchObject({ viewId: 'a', shareInitialResize: true })
      expect(payload.sliceProtocol).toBeUndefined()
      expect(payload.renderIfUnbound).toBeUndefined()
      if (state === 'disconnected') transport.connected = false
      if (state === 'changed mode') mode.mockReturnValue(true)
      if (state === 'new session') transport.id = 'other'
      if (state === 'new engine') transport.io.engine = {}
      if (state === 'late') acknowledge(new Error('timeout'))
      acknowledge(null, state === 'legacy' ? { ok: true } : { ok: true, sharedInitialResize: true })
      acknowledge(null, { ok: true, sharedInitialResize: true })
      expect(resume).toHaveBeenCalledTimes(state === 'shared' ? 1 : 0)
    })

  it.each(['ack', 'timeout', 'disconnected', 'new session', 'new engine', 'changed mode', 'send error'] as const)(
    'checks the reconnect queue only on the original negotiated transport (%s)', async state => {
      const mode = vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
      greeting.mock.calls[0][0]({ sid: transport.id, capabilities: ['conditional-first-frame-v1', 'first-frame-sync-v1'] })
      const resume = vi.fn()
      bindView('a', 'webp', 'always', resume)
      transport.emit.mock.calls[0][2](new Error('timeout'))
      expect(transport.emit).toHaveBeenCalledTimes(1)
      const sync = resume.mock.calls[0][0]
      expect(sync).toBeTypeOf('function')
      if (state === 'disconnected') transport.connected = false
      if (state === 'new engine') transport.io.engine = {}
      if (state === 'send error') transport.emit.mockImplementationOnce(() => { throw new Error('unavailable') })
      const waiting = sync(1234)
      if (state === 'disconnected' || state === 'new engine') {
        expect(transport.emit).toHaveBeenCalledTimes(1)
      } else if (state !== 'send error') {
        expect(transport.timeout).toHaveBeenLastCalledWith(1234)
        expect(transport.emit).toHaveBeenLastCalledWith('first_frame_sync', {}, expect.any(Function))
        if (state === 'new session') transport.id = 'replaced'
        if (state === 'changed mode') mode.mockReturnValue(false)
        transport.emit.mock.calls[1][2](state === 'timeout' ? new Error('timeout') : null, { ok: true })
      }
      await expect(waiting).resolves.toBe(['ack', 'timeout', 'send error'].includes(state))
    })

  it.each([true, false])('correlates a slow independent render with just its own reconnect (numeric: %s)', async numeric => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(numeric)
    greeting.mock.calls[0][0]({
      sid: transport.id, capabilities: ['conditional-first-frame-v1', 'first-frame-sync-v1', 'first-frame-sync-v2']
    })
    const seen = new Set<number>()
    for (const viewId of ['a', 'b', 'a']) {
      const resume = vi.fn()
      bindView(viewId, 'webp', 'always', resume)
      const [event, payload, acknowledge] = transport.emit.mock.lastCall!
      expect(event).toBe('bind_view')
      const { firstFrameAttemptId } = payload
      expect(Number.isSafeInteger(firstFrameAttemptId)).toBe(true)
      expect(firstFrameAttemptId).toBeGreaterThan(0)
      expect(seen.has(firstFrameAttemptId)).toBe(false)
      seen.add(firstFrameAttemptId)
      expect(payload.sliceProtocol).toBe(numeric ? 'slice-v1' : undefined)
      expect(payload.shareInitialResize).toBe(numeric ? undefined : true)
      acknowledge(new Error('timeout'))
      const wait = resume.mock.calls[0][0](4321)
      expect(transport.timeout).toHaveBeenLastCalledWith(4321)
      expect(transport.emit).toHaveBeenLastCalledWith(
        'first_frame_sync', { viewId, firstFrameAttemptId }, expect.any(Function)
      )
      transport.emit.mock.lastCall![2](null, { ok: true })
      await expect(wait).resolves.toBe(true)
    }
    bindView('a')
    bindView('a', 'webp', 'if-unbound')
    bindView('a', 'webp', 'share-initial')
    for (const [, payload] of transport.emit.mock.calls.slice(-3)) expect(payload).not.toHaveProperty('firstFrameAttemptId')
  })

  it('does not carry a render attempt across engines or past the remaining budget', async () => {
    const announce = greeting.mock.calls[0][0]
    announce({ sid: transport.id, capabilities: ['conditional-first-frame-v1', 'first-frame-sync-v2'] })
    const resume = vi.fn()
    bindView('a', 'webp', 'always', resume)
    transport.emit.mock.calls[0][2](new Error('timeout'))
    await expect(resume.mock.calls[0][0](0)).resolves.toBe(true)
    expect(transport.emit).toHaveBeenCalledTimes(1)
    transport.io.engine = {}
    announce({ sid: transport.id, capabilities: ['conditional-first-frame-v1', 'first-frame-sync-v1'] })
    bindView('a', 'webp', 'always', resume)
    expect(transport.emit.mock.calls[1][1]).not.toHaveProperty('firstFrameAttemptId')
    transport.emit.mock.calls[1][2](new Error('timeout'))
    const wait = resume.mock.calls[1][0](1000)
    expect(transport.emit).toHaveBeenLastCalledWith('first_frame_sync', {}, expect.any(Function))
    transport.emit.mock.lastCall![2](null, { ok: true })
    await expect(wait).resolves.toBe(true)
  })

  it.each(['shared', 'independent', 'older', 'unsupported'] as const)(
    'avoids a queue check on a known reconnect or an older connection (%s)', state => {
      const capabilities = state === 'unsupported' ? ['first-frame-sync-v1'] :
        state === 'older' ? ['conditional-first-frame-v1'] : ['conditional-first-frame-v1', 'first-frame-sync-v1']
      greeting.mock.calls[0][0]({ sid: transport.id, capabilities })
      const resume = vi.fn()
      bindView('a', 'webp', 'always', resume)
      const error = state === 'older' || state === 'unsupported' ? new Error('timeout') : null
      transport.emit.mock.calls[0][2](error, { ok: true, sharedInitialResize: state === 'shared' })
      expect(resume.mock.calls).toEqual(state === 'shared' || state === 'older' ? [[]] : [])
      expect(transport.emit).toHaveBeenCalledTimes(1)
    })

  it('marks an unsized remote reconnect and keeps ordinary render requests independent', () => {
    vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(false)
    bindView('a', 'webp', 'share-initial')
    bindView('a')
    bindView('a', 'webp', 'if-unbound')
    expect(transport.emit.mock.calls.map(([, data]) => data.shareInitialResize)).toEqual([true, undefined, undefined])
  })

  it('leaves offline initial and render requests to the workspace reconnect handler', async () => {
    transport.connected = false
    await expect(bindInitialViewWithAck('initial', () => true)).resolves.toBe(false)
    bindView('initial')
    expect(transport.emit).not.toHaveBeenCalled()
    transport.connected = true
    bindView('initial')
    expect(transport.emit).toHaveBeenCalledExactlyOnceWith('bind_view', expect.objectContaining({ viewId: 'initial' }))
  })

  it.each(['matching', 'wrong view', 'failed', 'other op', 'wrong message', 'old connection', 'closed mode', 'reused'])(
    'only trusts an unambiguous size notification from the current connection (%s)', async reason => {
      const mode = vi.spyOn(imagingModeController, 'isClientSliceModeActive').mockReturnValue(true)
      const request = () => requestInitialStackFrame('stack', { width: 400, height: 500 })
      if (reason === 'reused') {
        const first = request()
        transport.emit.mock.lastCall![2](new Error('timeout'))
        await expect(first).resolves.toBe(false)
      }
      const result = request()
      if (reason === 'old connection') transport.io.engine = {}
      if (reason === 'closed mode') mode.mockReturnValue(false)
      for (const listener of listeners) listener({
        success: reason !== 'failed', viewId: reason === 'wrong view' ? 'another' : 'stack',
        message: reason === 'wrong message' ? 'Operation accepted' : 'View size updated',
        opType: reason === 'other op' ? 'rotate' : undefined
      })
      transport.emit.mock.lastCall![2](new Error('timeout'))
      await expect(result).resolves.toBe(reason === 'matching')
    })
})
