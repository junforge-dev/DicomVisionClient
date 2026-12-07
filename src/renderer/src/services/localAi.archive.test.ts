import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditTargetRequest } from '@shared/generated/backendApi'
import { setCtAiEnabled } from '../composables/ui/ctAiPreference'
import { setApiBaseURL } from './apiBase'
import { getWorkspaceId, resetWorkspaceIdentityForTest } from './workspaceIdentity'
import { MAX_MASK_ARCHIVE_BYTES, organMaskApi, setLocalAiSessionAccess } from './localAi'

const origin = 'http://127.0.0.1:8100'
const capability = 'ab'.repeat(32)
const target: EditTargetRequest = {
  view_id:'a /&?中', confirmation_id:'c', frame_id:'f', expected_geometry_revision:1,
  expected_source_revision:'r', expected_collection_revision:3, idempotency_key:'key',
  source_key:{workspace_id:'w',series_id:'s',phase_id:null,data_revision:'r'}
}
const file = new Blob([new Uint8Array([0,255])])
const binary = 'application/octet-stream'
const run = (mode:'export'|'import', signal?:AbortSignal) => mode === 'export'
  ? organMaskApi.exportArchive!({...target,selected_mask_id:'m'},signal)
  : organMaskApi.importArchive!(target,file,signal)

describe('protected mask archive transport', () => {
  beforeEach(() => {
    setApiBaseURL(origin+'/api/v1')
    setCtAiEnabled(false)
    setLocalAiSessionAccess(capability)
  })
  afterEach(() => { setLocalAiSessionAccess(null); vi.unstubAllGlobals() })

  it('exports JSON to bytes and imports a raw blob with an encoded target while inference is off', async () => {
    expect(MAX_MASK_ARCHIVE_BYTES).toBe(66*1024*1024)
    const result = {id:'command',selected_mask_id:'m'}
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new Uint8Array([0,255]),{headers:{'Content-Type':binary}}))
      .mockResolvedValueOnce(Response.json(result))
    vi.stubGlobal('fetch',fetcher)
    const {signal} = new AbortController()
    expect(await run('export',signal)).toEqual(new Uint8Array([0,255]))
    expect(await run('import',signal)).toEqual(result)
    const [[out,write],[input,read]] = fetcher.mock.calls
    const prefix = origin+'/api/v1/segmentation/archive/'
    expect(out).toBe(prefix+'export')
    expect(JSON.parse(String(write!.body))).toEqual({...target,selected_mask_id:'m'})
    expect(String(input)).toBe(prefix+'import?'+new URLSearchParams({target:JSON.stringify(target)}))
    expect(read!.body).toBe(file)
    expect(new Headers(write!.headers).get('Content-Type')).toBe('application/json')
    expect(new Headers(read!.headers).get('Content-Type')).toBe(binary)
    for (const options of [write,read]) {
      expect(options).toMatchObject({method:'POST',signal,redirect:'error',cache:'no-store',credentials:'omit'})
      const headers = new Headers(options!.headers)
      expect(headers.get('X-DicomVision-AI-Capability')).toBe(capability)
      expect(headers.get('X-DicomVision-Workspace-Id')).toBe(getWorkspaceId())
    }
  })

  it('rejects an oversized file before fetch', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch',fetcher)
    const oversized = new Blob([])
    Object.defineProperty(oversized,'size',{value:66*1024*1024+1})
    await expect(organMaskApi.importArchive!(target,oversized)).rejects.toThrow('mask-archive-too-large')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([null,'1','invalid'])('enforces the stream cap with content-length %s and cancels the reader', async length => {
    const chunk = new Uint8Array(16*1024*1024)
    const cancel = vi.fn()
    const stream = new ReadableStream({pull(c) { c.enqueue(chunk) },cancel})
    const headers = new Headers({'Content-Type':binary})
    if (length !== null) headers.set('Content-Length',length)
    vi.stubGlobal('fetch',async () => new Response(stream,{headers}))
    await expect(run('export')).rejects.toThrow('mask-archive-too-large')
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it.each(['type','length','redirect','foreign','revoked'] as const)('rejects %s before reading archive bytes', async kind => {
    const headers = new Headers({'Content-Type':kind === 'type'?'text/html':binary})
    if (kind==='length') headers.set('Content-Length',String(MAX_MASK_ARCHIVE_BYTES+1))
    const r = new Response(new Uint8Array([1]),{headers})
    const reader = vi.spyOn(r.body!,'getReader')
    if (kind==='redirect') Object.defineProperty(r,'redirected',{value:true})
    if (kind==='foreign') Object.defineProperty(r,'url',{value:'https://remote.invalid/result'})
    vi.stubGlobal('fetch',async () => {
      if (kind==='revoked') setLocalAiSessionAccess(null)
      return r
    })
    await expect(run('export')).rejects.toThrow()
    expect(reader).not.toHaveBeenCalled()
  })

  it.each(['export','import'] as const)('checks workspace and authority after %s body reads', async mode => {
    for (const change of ['workspace','capability','abort']) {
      setLocalAiSessionAccess(capability)
      const controller = new AbortController()
      let end!: ReadableStreamDefaultController<Uint8Array>
      const r = new Response(new ReadableStream({start(c) {end=c}}),{headers:{
        'Content-Type':mode === 'export'?binary:'application/json'
      }})
      vi.stubGlobal('fetch',async () => r)
      const pending = run(mode,controller.signal)
      await vi.waitFor(() => expect(r.bodyUsed).toBe(true))
      if (change==='workspace') resetWorkspaceIdentityForTest('ws-'+crypto.randomUUID())
      else if (change==='capability') setLocalAiSessionAccess(capability)
      else controller.abort()
      end.enqueue(new TextEncoder().encode('{}')); end.close()
      await expect(pending).rejects.toThrow('local_ai_unavailable')
    }
  })

  it('rejects absent authority and aborted requests, and sanitizes server errors', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch',fetcher)
    setLocalAiSessionAccess(null)
    await expect(run('import')).rejects.toThrow('local_ai_unavailable')
    setLocalAiSessionAccess(capability)
    await expect(run('export',AbortSignal.abort())).rejects.toThrow('local_ai_unavailable')
    expect(fetcher).not.toHaveBeenCalled()
    for (const detail of ['mask-archive-invalid','/private/host-path']) {
      fetcher.mockResolvedValueOnce(Response.json({detail},{status:422}))
      await expect(run('export')).rejects.toThrow(detail.startsWith('/')?'local_ai_request_failed':detail)
    }
    fetcher.mockResolvedValueOnce(Response.json({detail:'denied'},{status:403}))
    await expect(run('import')).rejects.toThrow('local_ai_unavailable')
    await expect(run('export')).rejects.toThrow('local_ai_unavailable')
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
  it.each(['invalid-mask-archive','unsupported-archive-encoding','invalid-content-length','archive-byte-limit',
    'invalid-archive-target','mask-archive-source-mismatch','mask-archive-too-large','mask-archive-busy',
    'mask-archive-empty','mask-count-limit','mask-byte-limit','history-byte-limit'])('preserves the fixed server error %s', async code => {
    vi.stubGlobal('fetch',async () => Response.json({detail:code},{status:409}))
    await expect(run('import')).rejects.toThrow(new RegExp('^'+code+'$'))
  })
})
