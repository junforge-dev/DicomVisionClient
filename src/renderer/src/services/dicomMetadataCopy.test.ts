import { describe, expect, it, vi } from 'vitest'
import { getDicomDeidentifyJob, getDicomDeidentifyJobArtifact, getDicomTagModifyJobArtifact, postDicomDeidentifyArtifact, postDicomDeidentifyJob } from './typedApi'

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('./api', () => ({ api: { get, post } }))

const request = { seriesId: 'synthetic-series-id' }
const sourceName = 'patient-title-study-id-1.2.840.9-original.dcm'
const sourceFolder = 'patient-id-series-title'

describe('field-selective DICOM copy names', () => {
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
