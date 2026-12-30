import { tryRandomUuid } from '../utils/randomUuid'
import { getBackendOrigin } from './apiBase'

export const WORKSPACE_HEADER = 'X-DicomVision-Workspace-Id'
export const WORKSPACE_LIFETIME_HEADER = 'X-DicomVision-Workspace-Lifetime'

export function pinWorkspaceRequest(owner: {origin:string;workspace:string}, signal?:AbortSignal) {
  return {baseURL:owner.origin+'/api/v1',headers:{[WORKSPACE_HEADER]:owner.workspace},signal}
}

const WORKSPACE_STORAGE_KEY = 'dicomVision.workspaceId'
const WORKSPACE_BROADCAST_CHANNEL = 'dicomvision-workspace-presence'

type WorkspacePresenceMessage =
  | { type: 'probe'; workspaceId: string; instanceId: string }
  | { type: 'conflict'; workspaceId: string; instanceId: string; targetInstanceId: string }
  | { type: 'claim'; workspaceId: string; instanceId: string }

let workspaceId = ''
// A stored ID may belong to a restored window, a duplicated tab, an old
// build, or a persistent owner. Never infer its lifetime from its syntax.
let temporaryId = ''
let browserInstanceId = ''
let channel: BroadcastChannel | null = null
let initialized = false
const rotationListeners = new Set<() => void>()

export function onWorkspaceIdRotation(listener: () => void): () => void {
  rotationListeners.add(listener)
  return () => { rotationListeners.delete(listener) }
}

function createWorkspaceId(): string {
  return tryRandomUuid() ?? `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 18)}`
}

function readStoredWorkspaceId(): string {
  try {
    return String(globalThis.sessionStorage?.getItem(WORKSPACE_STORAGE_KEY) || '').trim()
  } catch {
    return ''
  }
}

function storeWorkspaceId(nextWorkspaceId: string): void {
  try {
    globalThis.sessionStorage?.setItem(WORKSPACE_STORAGE_KEY, nextWorkspaceId)
  } catch {
    // Storage can be unavailable in constrained browser contexts. The in-memory
    // ID still isolates this page lifetime.
  }
}

function rotateWorkspaceId(): void {
  retainWorkspaceReferences()
  workspaceId = createWorkspaceId()
  storeWorkspaceId(workspaceId)
  rotationListeners.forEach(listener => listener())
  channel?.postMessage({ type: 'claim', workspaceId, instanceId: browserInstanceId } satisfies WorkspacePresenceMessage)
}

function handlePresenceMessage(event: MessageEvent<WorkspacePresenceMessage>): void {
  const message = event.data
  if (!message || message.instanceId === browserInstanceId || message.workspaceId !== workspaceId) {
    return
  }

  if (message.type === 'probe' || message.type === 'claim') {
    channel?.postMessage({
      type: 'conflict',
      workspaceId,
      instanceId: browserInstanceId,
      targetInstanceId: message.instanceId
    } satisfies WorkspacePresenceMessage)
    return
  }

  if (message.type === 'conflict' && message.targetInstanceId === browserInstanceId) {
    rotateWorkspaceId()
  }
}

function copiedOpenerId(id: string): boolean {
  try {
    return window.opener?.sessionStorage?.getItem(WORKSPACE_STORAGE_KEY) === id
  } catch {
    // Cross-origin openers cannot be inspected. Presence checks still apply.
    return false
  }
}

function initializeWorkspaceIdentity(): void {
  if (initialized) {
    return
  }
  initialized = true
  browserInstanceId = createWorkspaceId()
  const previous = readStoredWorkspaceId()
  // window.open copies sessionStorage before the first socket handshake.
  // Isolate a copy immediately, but keep the child's own ID on reload.
  workspaceId = previous && !copiedOpenerId(previous) ? previous : createWorkspaceId()
  storeWorkspaceId(workspaceId)
  if (!previous && readStoredWorkspaceId() === workspaceId && isIndependentLaunch()) temporaryId = workspaceId

  if (typeof globalThis.BroadcastChannel !== 'function') {
    return
  }

  channel = new BroadcastChannel(WORKSPACE_BROADCAST_CHANNEL)
  channel.onmessage = handlePresenceMessage
  globalThis.setTimeout(() => {
    channel?.postMessage({ type: 'probe', workspaceId, instanceId: browserInstanceId } satisfies WorkspacePresenceMessage)
  }, 0)
}

export function getWorkspaceId(): string {
  initializeWorkspaceIdentity()
  return workspaceId
}

function isIndependentLaunch(): boolean {
  try {
    if (window.opener || window.top !== window || location.search || location.hash) return false
    return location.protocol === 'file:'
      ? Boolean(window.viewerApi) && location.pathname.endsWith('/index.html')
      : ['/', '/m', '/m/', '/index.html'].includes(location.pathname)
  } catch { return false }
}

export function retainWorkspaceReferences(): void {
  temporaryId = ''
}

export function usesSessionWorkspace(id: string, destination: string): boolean {
  if (!id || id !== temporaryId) return false
  if (readStoredWorkspaceId() !== id || !isIndependentLaunch()) {
    retainWorkspaceReferences()
    return false
  }
  try {
    const target = new URL(destination, location.href)
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return false
    // Do not require a new CORS preflight header at remote deployments.
    return target.origin === location.origin ||
      (location.protocol === 'file:' && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
  } catch { return false }
}

export function workspaceHeaders(id: string, destination = getBackendOrigin()): Record<string, string> {
  const headers: Record<string, string> = { [WORKSPACE_HEADER]: id }
  if (usesSessionWorkspace(id, destination)) headers[WORKSPACE_LIFETIME_HEADER] = 'session'
  return headers
}

export function resetWorkspaceIdentityForTest(nextWorkspaceId = ''): void {
  retainWorkspaceReferences()
  channel?.close()
  channel = null
  workspaceId = nextWorkspaceId
  browserInstanceId = ''
  initialized = false
  if (nextWorkspaceId) {
    storeWorkspaceId(nextWorkspaceId)
  }
}
