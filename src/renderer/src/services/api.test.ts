import { afterEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_DEV_BACKEND_ORIGIN } from '@shared/appConfig'
import { api, getApiBaseURL, getBackendOrigin, resolveBackendAssetUrl, setApiBaseURL } from './api'
import { pinWorkspaceRequest, resetWorkspaceIdentityForTest, WORKSPACE_HEADER } from './workspaceIdentity'
import { acknowledgeRegistration, beginDicomRegistration, currentRegistration, onDicomRegistrationStart, uploadRetention } from './dicomRegistration'
import { postApi, postDicomUpload } from './typedApi'

afterEach(() => {
  setApiBaseURL(`${DESKTOP_DEV_BACKEND_ORIGIN}/api/v1`)
  resetWorkspaceIdentityForTest()
})

describe('api service URL helpers', () => {
  it('normalizes API base URLs before resolving the backend origin', () => {
    setApiBaseURL('  http://backend.example.test/api/v1///  ')

    expect(getApiBaseURL()).toBe('http://backend.example.test/api/v1')
    expect(getBackendOrigin()).toBe('http://backend.example.test')
  })

  it('resolves backend-relative asset URLs against the backend origin', () => {
    setApiBaseURL('http://backend.example.test/api/v1/')

    expect(resolveBackendAssetUrl('/api/v1/dicom/thumbnail?seriesId=s1')).toBe(
      'http://backend.example.test/api/v1/dicom/thumbnail?seriesId=s1'
    )
    expect(resolveBackendAssetUrl('api/v1/dicom/fourD/preview')).toBe(
      'http://backend.example.test/api/v1/dicom/fourD/preview'
    )
    expect(resolveBackendAssetUrl('local-preview.png')).toBe('local-preview.png')
  })

  it('leaves already absolute asset URLs untouched', () => {
    expect(resolveBackendAssetUrl('https://cdn.example.test/image.png')).toBe('https://cdn.example.test/image.png')
    expect(resolveBackendAssetUrl('//cdn.example.test/image.png')).toBe('//cdn.example.test/image.png')
    expect(resolveBackendAssetUrl('data:image/png;base64,abc')).toBe('data:image/png;base64,abc')
    expect(resolveBackendAssetUrl('blob:https://app.example.test/123')).toBe('blob:https://app.example.test/123')
  })

  it('attaches the anonymous workspace id to API requests', async () => {
    resetWorkspaceIdentityForTest('workspace-test')

    const response = await api.request({
      url: '/ping',
      adapter: async (config) => ({
        config,
        data: config.headers,
        headers: {},
        status: 200,
        statusText: 'OK'
      })
    })

    expect(response.data?.[WORKSPACE_HEADER] ?? response.data?.get?.(WORKSPACE_HEADER)).toBe('workspace-test')
  })

  it('refuses to dispatch a picker upload pinned to a previous workspace', async () => {
    resetWorkspaceIdentityForTest('new-workspace')
    const adapter=vi.fn(async()=>({status:200,statusText:'OK',data:null,headers:{},config:{} as never}))
    await expect(api.post('/dicom/upload',{}, {adapter,headers:{[WORKSPACE_HEADER]:'old-workspace'}}))
      .rejects.toThrow('workspace-changed')
    expect(adapter).not.toHaveBeenCalled()
  })

  it('sends only confirmed, visible, multi-instance image registrations to the same upload destination', async () => {
    resetWorkspaceIdentityForTest('retain-one')
    const id = (i: number) => '00000000-0000-4000-9000-' + String(i).padStart(12, '0')
    const series = [0, 1, 2, 3, 4].map(i => ({seriesId: i === 3 ? 'not-an-id' : id(i),
      isImageSeries: i !== 2, instanceCount: i === 1 ? 1 : 3, folderPath: 'synthetic' }))
    const visible = [series[0], ...series.slice(0, 4)]
    const uploads: [string | null, string][] = []
    const config = { adapter: vi.fn(async config => {
      uploads.push([config.data.get('retainedSeriesIds'), config.headers.get('X-DicomVision-Registration')])
      const data = { seriesList: series, registrationRevision: 'a'.repeat(32) + '.' + uploads.length }
      return { status: 200, statusText: 'OK', headers: {}, config, data }
    }) }
    const files = [{ file: new File(['test'], 'i.dcm'), relativePath: 'i.dcm' }]
    const first = await postDicomUpload(files, config)
    const eligible = () => uploadRetention(visible, getApiBaseURL())
    expect(eligible()).toBeUndefined()
    acknowledgeRegistration(first)
    const retention = eligible()
    expect(retention?.seriesIds).toEqual([id(0)])
    expect(uploadRetention([], getApiBaseURL())).toBeUndefined()
    expect(uploadRetention(visible, 'https://different.test/api/v1')).toBeUndefined()
    const second = await postDicomUpload(files, config, undefined, retention)
    expect(uploads[0][0]).toBeNull()
    expect(uploads[1][0]).toBe(JSON.stringify([id(0)]))
    expect(uploads[1][1]).toMatch(/:a{32}\.1$/)
    acknowledgeRegistration(second)
    await expect(postDicomUpload(files, config, undefined, retention)).rejects.toThrow('Upload selection changed')
    expect(config.adapter).toHaveBeenCalledTimes(2)
    resetWorkspaceIdentityForTest('retain-two')
    expect(eligible()).toBeUndefined()
  })

  it('encodes upload view groups independently of retention and sends only the identity fields', async () => {
    const sid = '00000000-0000-4000-9000-000000000001'
    const id = '00000000-0000-4000-9000-000000000002'
    const group = { seriesIds: [sid, sid + '::phase::0'], viewIds: [id], hasLocalEdits: false }
    const sent: FormData[] = []
    const adapter = vi.fn(async config => {
      sent.push(config.data)
      return { status: 200, statusText: 'OK', headers: {}, config, data: {} }
    })
    const files = [{ file: new File(['test'], 'i.dcm'), relativePath: 'i.dcm' }]
    const local = { ...group, text: 'private note' }
    await postDicomUpload(files, { adapter }, undefined, undefined, [local])
    expect(sent[0].get('retainedSeriesIds')).toBeNull()
    expect(sent[0].get('uploadViewGroups')).toBe(JSON.stringify([group]))
    await postDicomUpload(files, { adapter }, undefined, undefined, [])
    expect(sent[1].get('uploadViewGroups')).toBeNull()
  })

  it('rejects invalid or excessive upload view groups without dispatching partial protection', async () => {
    const ids = Array.from({length: 2048}, (_, i) => '00000000-0000-4000-9000-' + String(i).padStart(12, '0'))
    const group = { seriesIds: [ids[0]], viewIds: [ids[1]], hasLocalEdits: true }
    const adapter = vi.fn(async () => ({status:200,statusText:'OK',data:null,headers:{},config:{} as never}))
    const files = [{ file: new File(['test'], 'i.dcm'), relativePath: 'i.dcm' }]
    for (const groups of [
      [{ ...group, viewIds: ['local-preview'] }],
      [{ ...group, seriesIds: ['not-registered'] }],
      Array(129).fill(group),
      [{ ...group, viewIds: ids }]
    ]) {
      await expect(postDicomUpload(files, {adapter}, undefined, undefined, groups)).rejects.toThrow('Upload view protection unavailable')
    }
    expect(adapter).not.toHaveBeenCalled()
  })

  it('never sends prior uploads after a server switch, even after returning to the same address', () => {
    resetWorkspaceIdentityForTest('retention-switch')
    const base = getApiBaseURL()
    const id = '00000000-0000-4000-9000-000000000012'
    const rows = [{ seriesId: id, isImageSeries: true, instanceCount: 3, folderPath: 'test' }]
    const data = { seriesId: id, seriesList: rows, registrationRevision: 'e'.repeat(32) + '.1' }
    beginDicomRegistration(undefined, 'upload').receive(data)
    acknowledgeRegistration(data)
    expect(uploadRetention(rows, base)?.seriesIds).toEqual([id])
    const late = { ...data }
    beginDicomRegistration(undefined, 'upload').receive(late)
    setApiBaseURL('https://different.test/api/v1')
    setApiBaseURL(base)
    acknowledgeRegistration(late)
    expect(currentRegistration(late)).toBe(false)
    expect(uploadRetention(rows, base)).toBeUndefined()
  })

  it('omits oversized, unconfirmed, retired and non-upload references without silently selecting the first 1024', () => {
    resetWorkspaceIdentityForTest('retention-limit')
    const rows = Array.from({length: 1025}, (_, n) => ({
      seriesId: '00000000-0000-4000-9000-' + String(n).padStart(12, '0'), isImageSeries: true, instanceCount: 3, folderPath: 'test'
    }))
    const data = { seriesId: rows[0].seriesId, seriesList: rows, registrationRevision: 'e'.repeat(32) + '.1' }
    const eligible = () => uploadRetention(rows, getApiBaseURL())
    beginDicomRegistration().receive(data)
    acknowledgeRegistration(data)
    expect(eligible()).toBeUndefined()
    beginDicomRegistration(undefined, 'upload').receive(data)
    acknowledgeRegistration(data)
    expect(eligible()).toBeUndefined()
    expect(uploadRetention(rows.slice(0, 1024), getApiBaseURL())?.seriesIds).toHaveLength(1024)
    const next = { seriesId: data.seriesId, registrationRevision: 'e'.repeat(32) + '.2',
      removedSeriesIds: [data.seriesId], registrationRecovery: { activeSeriesIds: [data.seriesId, rows[1].seriesId], seriesList: [] } }
    beginDicomRegistration().receive(next)
    acknowledgeRegistration(next)
    expect(eligible()?.seriesIds).toEqual([rows[1].seriesId])
    const lost = { ...data, registrationRevision: null }
    beginDicomRegistration(undefined, 'upload').receive(lost)
    acknowledgeRegistration(lost)
    expect(eligible()).toBeUndefined()
  })

  it('checks an interrupted registration exactly once for a transport failure or cancellation', async () => {
    const interrupted = vi.fn()
    const start = vi.fn(() => interrupted)
    const unsubscribe = onDicomRegistrationStart(start)
    const config = { adapter: vi.fn(async () => { throw new Error('offline') }) }
    try {
      await expect(postApi('LoadSampleFolderApiV1DicomLoadSamplePost', undefined, config)).rejects.toThrow('offline')
      expect(interrupted).toHaveBeenCalledOnce()
      await expect(postDicomUpload([{ file: new File(['test'], 'i.dcm'), relativePath: 'i.dcm' }], config)).rejects.toThrow('offline')
      expect(interrupted).toHaveBeenCalledTimes(2)
      const controller = new AbortController()
      const request = beginDicomRegistration({ signal: controller.signal })
      request.receive({})
      controller.abort()
      request.interrupted()
      expect(start).toHaveBeenCalledTimes(3)
      expect(interrupted).toHaveBeenCalledTimes(3)
    } finally {
      unsubscribe()
    }
  })

  it.each(['applied', 'owner', 'superseded', 'detached'])('ignores a late cancellation when %s', action => {
    const interrupted = vi.fn()
    const unsubscribe = onDicomRegistrationStart(() => interrupted)
    try {
      const controller = new AbortController()
      const request = beginDicomRegistration({ signal: controller.signal })
      const data = { registrationRevision: 'd'.repeat(32) + '.1' }
      request.receive(data)
      if (action === 'applied') acknowledgeRegistration(data)
      if (action === 'owner') {
        const previous = getApiBaseURL()
        setApiBaseURL('http://127.0.0.1:17882/api/v1')
        setApiBaseURL(previous)
      }
      if (action === 'superseded') beginDicomRegistration()
      if (action === 'detached') unsubscribe()
      controller.abort()
      request.interrupted()
      expect(interrupted).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('only acknowledges applied registrations on their originating workspace and backend', async () => {
    resetWorkspaceIdentityForTest('registration-one')
    const headers: string[] = []
    const config = { adapter: vi.fn(async config => {
      headers.push(config.headers.get('X-DicomVision-Registration'))
      const data = { registrationRevision: 'b'.repeat(32) + '.' + headers.length }
      return { status: 200, statusText: 'OK', headers: {}, config, data }
    }) }
    const first = await postApi('LoadFolderApiV1DicomLoadFolderPost', { folderPath: '/ct' }, config)
    expect(headers[0]).toMatch(/:0$/)
    acknowledgeRegistration(first)
    const dropped = await postApi('LoadSampleFolderApiV1DicomLoadSamplePost', undefined, config)
    const retry = await postDicomUpload([{ file: new File(['test'], 'i.dcm'), relativePath: 'i.dcm' }], config)
    expect(headers[1]).toMatch(/:b{32}\.1$/)
    expect(headers[2]).toMatch(/:b{32}\.1$/)
    expect(currentRegistration(dropped)).toBe(false)
    acknowledgeRegistration(retry)
    acknowledgeRegistration(dropped)
    const pinned = await postApi('LoadFolderApiV1DicomLoadFolderPost', { folderPath: '/ct' },
      { ...config, baseURL: 'http://earlier.test/api/v1' })
    expect(headers[3]).toMatch(/:0$/)
    expect(currentRegistration(pinned)).toBe(false)
    const current = await postApi('LoadSampleFolderApiV1DicomLoadSamplePost', undefined, config)
    expect(headers[4]).toMatch(/:b{32}\.3$/)
    resetWorkspaceIdentityForTest('registration-two')
    expect(currentRegistration(current)).toBe(false)
    await postApi('LoadSampleFolderApiV1DicomLoadSamplePost', undefined, config)
    expect(headers[5]).toMatch(/:0$/)
  })

  it('keeps file-restore requests on the originating backend across lazy API loading', async () => {
    resetWorkspaceIdentityForTest('workspace-one')
    const owner={origin:'http://original.test',workspace:'workspace-one'}
    const signal=new AbortController().signal
    const config=pinWorkspaceRequest(owner,signal)
    owner.origin='http://switched.test'
    setApiBaseURL(owner.origin+'/api/v1')
    const adapter=vi.fn(async(config)=>({status:200,statusText:'OK',data:null,headers:{},config}))
    await api.post('/workspace/source-identities',{seriesIds:['s']},{...config,adapter})
    expect(adapter.mock.calls[0][0].baseURL).toBe('http://original.test/api/v1')
    expect(adapter.mock.calls[0][0].signal).toBe(signal)
    resetWorkspaceIdentityForTest('workspace-two')
    await expect(api.post('/dicom/tags',{}, {...config,adapter})).rejects.toThrow('workspace-changed')
    expect(adapter).toHaveBeenCalledTimes(1)
  })
})
