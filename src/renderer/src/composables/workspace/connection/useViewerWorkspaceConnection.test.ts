import { ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useViewerWorkspaceConnection } from './useViewerWorkspaceConnection'

const connectSocketMock = vi.hoisted(() => vi.fn())
const getSocketMock = vi.hoisted(() => vi.fn())
const setApiBaseURLMock = vi.hoisted(() => vi.fn())

vi.mock('../../../services/socket', () => ({
  connectSocket: connectSocketMock,
  getSocket: getSocketMock
}))

vi.mock('../../../services/apiBase', () => ({
  setApiBaseURL: setApiBaseURLMock
}))

type EventHandler = (...args: unknown[]) => void

function createEventTarget() {
  const listeners = new Map<string, Set<EventHandler>>()

  return {
    listeners,
    on(event: string, handler: EventHandler) {
      const eventListeners = listeners.get(event) ?? new Set<EventHandler>()
      eventListeners.add(handler)
      listeners.set(event, eventListeners)
    },
    off(event: string, handler: EventHandler) {
      listeners.get(event)?.delete(handler)
    },
    emit(event: string, ...args: unknown[]) {
      listeners.get(event)?.forEach((handler) => handler(...args))
    }
  }
}

function createSocketHarness() {
  const socketEvents = createEventTarget()
  const managerEvents = createEventTarget()
  const socket = {
    disconnect: vi.fn(),
    on: socketEvents.on,
    off: socketEvents.off,
    io: {
      on: managerEvents.on,
      off: managerEvents.off
    }
  }

  connectSocketMock.mockReturnValue(socket)
  getSocketMock.mockReturnValue(socket)
  return { managerEvents, socketEvents, socket }
}

function createConnectionHarness() {
  const callbacks = {
    onConnected: vi.fn(),
    onDisconnected: vi.fn(),
    onReconnecting: vi.fn(),
    onImageUpdate: vi.fn(),
    onImageMetadataUpdate: vi.fn(),
    onMprStateUpdate: vi.fn(),
    onViewProgress: vi.fn(),
    onHoverInfo: vi.fn(),
    onImageError: vi.fn(),
    onFourDPhaseIndex: vi.fn(),
    onFourDPlaybackState: vi.fn()
  }
  const connection = useViewerWorkspaceConnection({
    backendOrigin: ref('http://127.0.0.1:18080'),
    ...callbacks
  })
  return { callbacks, connection }
}

afterEach(() => {
  connectSocketMock.mockReset()
  getSocketMock.mockReset()
  setApiBaseURLMock.mockReset()
})

describe('useViewerWorkspaceConnection reconnect lifecycle', () => {
  it('retires the previous transport without disconnecting an unrelated current socket', () => {
    const own = createSocketHarness()
    const { connection } = createConnectionHarness()
    connection.connectBackend()
    connection.cleanupSocketListeners(true)
    expect(own.socket.disconnect).toHaveBeenCalledOnce()
    connection.connectBackend()
    const other = createSocketHarness()
    connection.cleanupSocketListeners(true)
    expect(other.socket.disconnect).not.toHaveBeenCalled()
  })

  it('rejects callbacks captured before disconnect, same-socket reconnect or cleanup', () => {
    const { socketEvents } = createSocketHarness()
    const { callbacks, connection } = createConnectionHarness()
    connection.connectBackend()
    socketEvents.emit('connect')
    const previous = [...socketEvents.listeners.get('hover_info')!][0]
    socketEvents.emit('disconnect')
    previous({ viewId: 'a', displayText: 'disconnected' })
    socketEvents.emit('connect')
    previous({ viewId: 'a', displayText: 'earlier' })
    socketEvents.emit('hover_info', { viewId: 'a', displayText: 'current' })
    const current = [...socketEvents.listeners.get('hover_info')!][0]
    connection.cleanupSocketListeners()
    current({ viewId: 'a', displayText: 'unmounted' })
    expect(callbacks.onHoverInfo.mock.calls).toEqual([[{ viewId: 'a', displayText: 'current' }]])
  })

  it('reports disconnect and reconnect states and asks the workspace to rebind views', () => {
    const { managerEvents, socketEvents } = createSocketHarness()
    const { callbacks, connection } = createConnectionHarness()

    connection.connectBackend()

    expect(connection.connectionState.value).toBe('connecting')
    expect(setApiBaseURLMock).toHaveBeenCalledWith('http://127.0.0.1:18080/api/v1')

    socketEvents.emit('connect')
    expect(connection.connectionState.value).toBe('connected')
    expect(callbacks.onConnected).toHaveBeenCalledTimes(1)

    socketEvents.emit('disconnect')
    expect(connection.connectionState.value).toBe('disconnected')
    expect(callbacks.onDisconnected).toHaveBeenCalledTimes(1)

    managerEvents.emit('reconnect_attempt')
    expect(connection.connectionState.value).toBe('reconnecting')
    expect(callbacks.onReconnecting).toHaveBeenCalledTimes(1)

    managerEvents.emit('reconnect')
    expect(connection.connectionState.value).toBe('reconnecting')
    expect(callbacks.onConnected).toHaveBeenCalledTimes(1)
    // The Manager has recovered its transport. The namespace still has to receive CONNECT.
    socketEvents.emit('connect')
    expect(connection.connectionState.value).toBe('connected')
    expect(callbacks.onConnected).toHaveBeenCalledTimes(2)
  })

  it('does not accumulate duplicate socket listeners when reconnect setup runs again', () => {
    const { managerEvents, socketEvents } = createSocketHarness()
    const { callbacks, connection } = createConnectionHarness()

    connection.connectBackend()
    connection.connectBackend()

    expect(socketEvents.listeners.get('connect')).toHaveLength(1)
    expect(socketEvents.listeners.get('image_update')?.size ?? 0).toBe(0)
    socketEvents.emit('connect')
    expect(socketEvents.listeners.get('image_update')).toHaveLength(1)
    managerEvents.emit('reconnect')
    expect(callbacks.onConnected).toHaveBeenCalledTimes(1)
  })
})
