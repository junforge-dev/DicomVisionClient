import { isVolumeDataVersion } from '../../../rendering/presentedExportFrame'
import { getBackendOrigin, onApiBaseURLChange } from '../../../services/apiBase'
import { getWorkspaceId, onWorkspaceIdRotation, pinWorkspaceRequest } from '../../../services/workspaceIdentity'
import type { ViewerTabItem } from '../../../types/viewer'

/** A queued series copy can outlive its tab, but not its workspace or source version. */
export function beginTagCopy(tab: ViewerTabItem) {
  const version = tab.tagDataVersion
  const index = tab.tagIndex
  if (tab.viewType !== 'Tag' || !tab.seriesId || tab.tagIsLoading || tab.tagLoadError ||
      tab.tagSourceStatus !== 'verified' || !isVolumeDataVersion(version) ||
      index == null || !Number.isSafeInteger(index) || index < 0 || index >= (tab.tagTotal ?? 0)) return null
  const owner = { origin: getBackendOrigin(), workspace: getWorkspaceId() }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const detachOwner = onWorkspaceIdRotation(cancel)
  const detachOrigin = onApiBaseURLChange(cancel)
  let jobId: string | undefined
  const active = () => !controller.signal.aborted && getBackendOrigin() === owner.origin && getWorkspaceId() === owner.workspace
  const checkArtifact = (artifact: { dataVersion?: string }) => {
    if (!active() || artifact.dataVersion !== version) throw new Error('tag-source-changed')
  }
  return {
    source: { seriesId: tab.seriesId, index, expectedDataVersion: version },
    request: pinWorkspaceRequest(owner, controller.signal),
    active, cancel, checkArtifact,
    checkJob(job: { jobId: string; dataVersion?: string; status?: string }) {
      checkArtifact(job)
      if (!job.jobId?.trim() || (jobId && job.jobId !== jobId) || job.status === 'cancelled') throw new Error('tag-job-changed')
      jobId = job.jobId
    },
    release() { cancel(); detachOwner(); detachOrigin() }
  }
}

export type TagCopy = NonNullable<ReturnType<typeof beginTagCopy>>
