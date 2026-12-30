import { describe, expect, it, vi } from 'vitest'
import { waitForDicomJob, getDicomJobProgress, type BackgroundJob } from './dicomJobTask'

const copy = {
  packaging: 'Packaging',
  preparing: 'Preparing',
  progress: (processed: number, total: number, percent: number) => `${processed}/${total} ${percent}%`
}

function createJob(overrides: Partial<BackgroundJob>): BackgroundJob {
  return {
    jobId: 'job-1',
    status: 'running',
    ...overrides
  }
}

describe('dicom job progress', () => {
  it('uses backend progress percent when available', () => {
    const progress = getDicomJobProgress(
      createJob({
        processedCount: 2,
        progressPercent: 48.6,
        totalCount: 10
      }),
      copy
    )

    expect(progress.percent).toBe(49)
    expect(progress.label).toBe('2/10 49%')
  })

  it('marks processed but not succeeded jobs as packaging', () => {
    const progress = getDicomJobProgress(
      createJob({
        processedCount: 10,
        totalCount: 10
      }),
      copy
    )

    expect(progress.isPackaging).toBe(true)
    expect(progress.percent).toBe(100)
    expect(progress.label).toBe('Packaging')
  })

  it('keeps succeeded jobs at a completed progress state', () => {
    const progress = getDicomJobProgress(
      createJob({
        status: 'succeeded',
        totalCount: 10
      }),
      copy
    )

    expect(progress.isPackaging).toBe(false)
    expect(progress.percent).toBe(100)
    expect(progress.processed).toBe(10)
  })

  it('clamps processed count to the reported total', () => {
    const progress = getDicomJobProgress(
      createJob({
        processedCount: 12,
        totalCount: 10
      }),
      copy
    )

    expect(progress.processed).toBe(10)
    expect(progress.percent).toBe(100)
    expect(progress.label).toBe('Packaging')
  })

  it('falls back to calculated percent when backend percent is not finite', () => {
    const progress = getDicomJobProgress(
      createJob({
        processedCount: 3,
        progressPercent: Number.NaN,
        totalCount: 10
      }),
      copy
    )

    expect(progress.percent).toBe(30)
    expect(progress.label).toBe('3/10 30%')
  })
})

describe('DICOM job status polling', () => {
  it('does not swallow a rejected terminal receipt or retry a source mismatch as a network error', async () => {
    for (const status of ['running', 'succeeded'] as const) {
      const getJob = vi.fn(async (): Promise<BackgroundJob> => ({ jobId: 'other', status }))
      await expect(waitForDicomJob<BackgroundJob>({ jobId: 'current', status: 'pending' }, getJob, {
        intervalMs: 0, maxPolls: 3, timeoutMessage: 'timed out',
        onProgress: job => { if (job.jobId !== 'current') throw new Error('source mismatch') }
      })).rejects.toThrow('source mismatch')
      expect(getJob).toHaveBeenCalledTimes(1)
    }
  })

  it('still retries a failed fetch before processing the first returned receipt', async () => {
    const getJob = vi.fn(async (): Promise<BackgroundJob> => ({ jobId: 'current', status: 'succeeded' }))
      .mockRejectedValueOnce(new Error('interrupted'))
    const progress = vi.fn()
    const result = await waitForDicomJob<BackgroundJob>({ jobId: 'current', status: 'pending' }, getJob, {
      intervalMs: 0, maxPolls: 3, timeoutMessage: 'timed out', onProgress: progress
    })
    expect(result.status).toBe('succeeded')
    expect(progress.mock.calls.map(([job]) => job.status)).toEqual(['pending', 'succeeded'])
  })
})
