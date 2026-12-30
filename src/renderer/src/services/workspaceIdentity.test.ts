import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { connectSocket } from './socket'
import {
  getWorkspaceId, resetWorkspaceIdentityForTest, retainWorkspaceReferences, usesSessionWorkspace,
  workspaceHeaders, WORKSPACE_HEADER, WORKSPACE_LIFETIME_HEADER
} from './workspaceIdentity'

type Auth = { workspaceId: string; workspaceLifetime?: 'session' }
type Authenticate = (reply: (value: Auth) => void) => void
const auth = vi.hoisted(() => vi.fn<(fn: Authenticate) => void>())
vi.mock('socket.io-client', () => ({
  io: (_origin: string, settings: { auth: Authenticate }) => {
    auth(settings.auth)
    return { on: vi.fn(), disconnect: vi.fn(), io: { on: vi.fn() } }
  }
}))

const storageKey = 'dicomVision.workspaceId'
const origin = location.origin

async function request(baseURL = origin + '/api/v1', url = '/dicom/list') {
  const response = await api.request({
    baseURL, url, headers: { [WORKSPACE_LIFETIME_HEADER]: 'session' },
    adapter: async config => ({ config, data: config.headers, headers: {}, status: 200, statusText: 'OK' })
  })
  return {
    workspaceId: response.data.get(WORKSPACE_HEADER),
    workspaceLifetime: response.data.get(WORKSPACE_LIFETIME_HEADER)
  }
}

function socketAuth() {
  const answer = vi.fn<(value: Auth) => void>()
  auth.mock.calls.at(-1)![0](answer)
  return answer.mock.calls[0][0]
}

describe('workspace ownership', () => {
  beforeEach(() => {
    auth.mockClear()
    sessionStorage.removeItem(storageKey)
    vi.stubGlobal('BroadcastChannel', undefined)
  })
  afterEach(() => {
    resetWorkspaceIdentityForTest()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sessionStorage.removeItem(storageKey)
    history.replaceState(null, '', '/')
  })

  it.each(['/', '/m', '/m/'])('labels a new same-origin %s workspace, HTTP before socket and on reconnect', async route => {
    history.replaceState(null, '', route)
    const headers = await request()
    const id = getWorkspaceId()
    expect(headers).toEqual({ workspaceId: id, workspaceLifetime: 'session' })
    expect(sessionStorage.getItem(storageKey)).toEqual(id)
    connectSocket(origin)
    expect(socketAuth()).toEqual(headers)
    expect(workspaceHeaders(id, origin)).toEqual({ [WORKSPACE_HEADER]: id, [WORKSPACE_LIFETIME_HEADER]: 'session' })
    expect(workspaceHeaders('earlier', origin)).toEqual({ [WORKSPACE_HEADER]: 'earlier' })
    retainWorkspaceReferences()
    expect(socketAuth()).toStrictEqual({ workspaceId: id })
    expect((await request()).workspaceLifetime).toBeUndefined()
  })

  it.each(['/?workspaceId=example', '/m#study', '/cases/selected'])('does not opt in a deep link %s', async path => {
    history.replaceState(null, '', path)
    connectSocket(origin)
    expect(socketAuth()).toStrictEqual({ workspaceId: getWorkspaceId() })
    expect((await request()).workspaceLifetime).toBeUndefined()
  })

  it('does not send the additional header to separate origins, including absolute request URLs', async () => {
    const remote = 'https://viewer.example.test:8000'
    connectSocket(remote)
    expect(socketAuth()).toStrictEqual({ workspaceId: getWorkspaceId() })
    expect((await request(remote)).workspaceLifetime).toBeUndefined()
    expect((await request(origin, remote + '/api/v1/dicom/list')).workspaceLifetime).toBeUndefined()
    expect((await request(origin, '//viewer.example.test/api/v1/test')).workspaceLifetime).toBeUndefined()
  })

  it('limits a packaged local viewer to its loopback server', () => {
    vi.stubGlobal('location', new URL('file:///renderer/index.html'))
    vi.stubGlobal('viewerApi', {})
    const id = getWorkspaceId()
    expect(usesSessionWorkspace(id, 'http://127.0.0.1:18888')).toBe(true)
    expect(usesSessionWorkspace(id, 'http://127.0.0.1.example.test:18888')).toBe(false)
    expect(usesSessionWorkspace(id, 'http://192.0.2.1:18888')).toBe(false)
  })

  it('preserves an existing ID across a restored window or a copy without opting it into cleanup', async () => {
    const { workspaceId } = await request()
    resetWorkspaceIdentityForTest()
    connectSocket(origin)
    expect(socketAuth()).toStrictEqual({ workspaceId })
    expect((await request()).workspaceLifetime).toBeUndefined()
  })

  it('does not opt in after storage loss, even if the previous value comes back', () => {
    connectSocket(origin)
    const id = getWorkspaceId()
    sessionStorage.setItem(storageKey, 'another')
    expect(socketAuth()).toStrictEqual({ workspaceId: id })
    sessionStorage.setItem(storageKey, id)
    expect(usesSessionWorkspace(id, origin)).toBe(false)
  })

  it('isolates a copied same-origin opener before either transport connects and keeps the child on reload', async () => {
    sessionStorage.setItem(storageKey, 'opener-id')
    vi.stubGlobal('opener', { sessionStorage: { getItem: () => 'opener-id' } })
    connectSocket(origin)
    const id = getWorkspaceId()
    expect(id).not.toBe('opener-id')
    expect(socketAuth()).toStrictEqual({ workspaceId: id })
    expect((await request()).workspaceId).toBe(id)
    resetWorkspaceIdentityForTest()
    expect(getWorkspaceId()).toBe(id)
  })

  it('keeps an explicit ID if the opener is inaccessible', () => {
    sessionStorage.setItem(storageKey, 'saved-id')
    vi.stubGlobal('opener', { get sessionStorage() { throw new Error('cross-origin') } })
    expect(getWorkspaceId()).toBe('saved-id')
    expect(usesSessionWorkspace('saved-id', origin)).toBe(false)
  })

  it.each(['opener', 'inaccessible', 'default', 'persistent'])('does not mark a workspace with %s ownership', async kind => {
    if (kind === 'opener') vi.stubGlobal('opener', {})
    else if (kind === 'inaccessible') vi.stubGlobal('sessionStorage', { getItem() { throw new Error() } })
    else sessionStorage.setItem(storageKey, kind)
    expect((await request()).workspaceLifetime).toBeUndefined()
    connectSocket(origin)
    expect(socketAuth()).toStrictEqual({ workspaceId: getWorkspaceId() })
  })
})
