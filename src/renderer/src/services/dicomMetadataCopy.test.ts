import { describe, expect, it, vi } from 'vitest'
import { isRetainedCodeRefusal } from './dicomMetadataCopy'
import { getDicomDeidentifyJob, getDicomDeidentifyJobArtifact, getDicomTagModifyJobArtifact, postDicomDeidentifyArtifact, postDicomDeidentifyJob, postDicomTagModifyArtifact } from './typedApi'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('./api', () => ({ api: { get, post } }))

const request = { seriesId: 'synthetic-series-id' }
const sourceName = 'patient-title-study-id-1.2.840.9-original.dcm'
const sourceFolder = 'patient-id-series-title'

describe('field-selective DICOM copy names', () => {
  it('recognizes only the exact refusal from the binary endpoint or a failed job', async () => {
    const detail = 'A retained DICOM code may contain selected identifying information'
    const bytes = new TextEncoder().encode(JSON.stringify({ detail }))
    post.mockRejectedValueOnce({ response: { status: 422, data: bytes.buffer } })
    await expect(postDicomDeidentifyArtifact(request).catch(isRetainedCodeRefusal)).resolves.toBe(true)
    get.mockResolvedValueOnce({ data: { jobId: 'copy', status: 'failed', error: detail } })
    expect(isRetainedCodeRefusal(await getDicomDeidentifyJob('copy'))).toBe(true)
    for (const data of [new Uint8Array(8193), { detail: [detail] }, { detail: detail + ' ' }, bytes.slice(1)]) {
      expect(isRetainedCodeRefusal({ response: { status: 422, data } })).toBe(false)
    }
  })

  it.each(['volume::original', 'volume::changed', ''])('keeps the actual source version of direct and queued artifacts (%s)', async value => {
    const response = { data: Uint8Array.of(1).buffer, headers: value ? { 'x-dicomvision-data-version': value } : {} }
    const bound = { ...request, expectedDataVersion: 'volume::original' }
    get.mockResolvedValue(response)
    post.mockResolvedValue(response)
    for (const artifact of [
      await getDicomDeidentifyJobArtifact('copy'),
      await postDicomDeidentifyArtifact(bound),
      await getDicomTagModifyJobArtifact('edit'),
      await postDicomTagModifyArtifact({ ...bound, tagPath: ['0008103E'], value: 'new' })
    ]) {
      expect(artifact.dataVersion).toBe(value || undefined)
    }
  })

  it.each(['dicom', 'zip'] as const)('ignores identifying header names for %s direct and job downloads', async kind => {
    const response = { data: Uint8Array.of(1, 2).buffer, headers: {
      'content-disposition': `attachment; filename="${sourceName}"`, 'x-dicomvision-file-name': sourceName,
      'x-dicomvision-series-folder': sourceFolder, 'x-dicomvision-artifact-kind': kind,
      'content-type': kind === 'zip' ? 'application/zip' : 'application/dicom'
    } }
    get.mockResolvedValue(response)
    post.mockResolvedValue(response)
    for (const artifact of [await getDicomDeidentifyJobArtifact('job'), await postDicomDeidentifyArtifact(request)]) {
      expect(artifact).toMatchObject({ artifactKind: kind, data: Uint8Array.of(1, 2), seriesFolder: 'dicom-metadata-copy',
        fileName: kind === 'zip' ? 'dicom-metadata-copy.zip' : 'instance-00001.dcm' })
    }
    expect(await getDicomTagModifyJobArtifact('other-job')).toMatchObject({ fileName: sourceName, seriesFolder: sourceFolder })
  })

  it('does not surface source names from successful job creation or polling', async () => {
    const response = { data: { jobId: 'job', status: 'succeeded', artifactKind: 'zip', fileName: sourceName, seriesFolder: sourceFolder } }
    post.mockResolvedValue(response)
    get.mockResolvedValue(response)
    for (const job of [await postDicomDeidentifyJob(request), await getDicomDeidentifyJob('job')]) {
      expect(job).toMatchObject({ jobId: 'job', status: 'succeeded', fileName: 'dicom-metadata-copy.zip', seriesFolder: 'dicom-metadata-copy' })
    }
  })
})
