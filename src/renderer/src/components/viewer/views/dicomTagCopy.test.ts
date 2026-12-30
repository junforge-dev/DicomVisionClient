import { describe, expect, it } from 'vitest'
import type { ViewerTabItem } from '../../../types/viewer'
import { getApiBaseURL, setApiBaseURL } from '../../../services/apiBase'
import { beginTagCopy } from './dicomTagCopy'

const dataVersion = 'volume::' + 'a'.repeat(64)
const source = (): ViewerTabItem => ({
  viewType: 'Tag', tagIndex: 1, tagTotal: 3, seriesId: 'series',
  tagSourceStatus: 'verified', tagDataVersion: dataVersion
} as ViewerTabItem)

describe('source-bound tag copies', () => {
  it.each([{ tagDataVersion: '' }, { tagIndex: 3 }, { tagSourceStatus: 'unverified' as const },
    { tagIsLoading: true }, { tagLoadError: 'failed' }])('refuses to start on %o', invalid => {
    expect(beginTagCopy({ ...source(), ...invalid })).toBeNull()
  })
  it.each([undefined, '', 'volume::' + 'b'.repeat(64)])('rejects an artifact or receipt with version %s', wrong => {
    const copy = beginTagCopy(source())!
    try {
      expect(() => copy.checkJob({ jobId: '1', dataVersion: wrong })).toThrow()
      expect(() => copy.checkArtifact({ dataVersion: wrong })).toThrow()
    } finally { copy.release() }
  })
  it('keeps the submitted item for background jobs and rejects a different job or cancelled receipt', () => {
    const tab = source()
    const copy = beginTagCopy(tab)!
    try {
      copy.checkJob({ jobId: '1', dataVersion })
      tab.tagIndex = 2
      tab.seriesId = 'new'
      expect(copy.source).toEqual({ seriesId: 'series', index: 1, expectedDataVersion: dataVersion })
      expect(() => copy.checkJob({ jobId: 'other', dataVersion })).toThrow()
      expect(() => copy.checkJob({ jobId: '1', dataVersion, status: 'cancelled' })).toThrow()
      copy.checkArtifact({ dataVersion })
      copy.cancel()
      expect(copy.request.signal?.aborted).toBe(true)
      expect(() => copy.checkArtifact({ dataVersion })).toThrow()
    } finally { copy.release() }
  })
  it('rejects a delayed receipt after server A to B to A', () => {
    const old = getApiBaseURL()
    const copy = beginTagCopy(source())!
    try {
      setApiBaseURL('http://127.0.0.1:18754/api/v1')
      setApiBaseURL(old)
      expect(() => copy.checkJob({ jobId: '1', dataVersion })).toThrow()
      expect(() => copy.checkArtifact({ dataVersion })).toThrow()
    } finally { copy.release(); setApiBaseURL(old) }
  })
})
