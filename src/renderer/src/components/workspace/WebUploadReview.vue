<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { AxiosError } from 'axios'
import { webUploadTransport } from '../../services/webUploadTransport'
import type { LoadFolderResponse, SeriesSummary } from '@shared/generated/backendApi'
import { uploadRetention, type UploadRetention, type UploadViewGroup } from '../../services/dicomRegistration'
import { viewerRuntime, type DicomUploadItem } from '../../platform/runtime'
import type { DicomUploadProgress, postDicomUpload } from '../../services/typedApi'
import { getWorkspaceId, pinWorkspaceRequest } from '../../services/workspaceIdentity'

const props = defineProps<{
  isZh: boolean
  seriesList?: readonly SeriesSummary[]
  getUploadViewGroups?: () => UploadViewGroup[]
}>()
const mayReplaceImages = computed(() => props.seriesList?.some(series => series.isImageSeries))
const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const backButton = useTemplateRef<HTMLButtonElement>('backButton')
const review = shallowRef<{ origin: string; count: number; size: number; retention?: UploadRetention } | null>(null)
const retainDuplicates = ref(true)
const sending = ref(false)
const freshTab = shallowRef<{ url: string; protectsEdits: boolean } | null>(null)
const isOpen = computed(() => Boolean(review.value || freshTab.value))
// Confirm disappears during the request. A conflict replaces the contents of
// the same modal, so the browser won't run its initial focus algorithm again.
watch(freshTab, conflict => {
  if (conflict && dialog.value?.open && document.activeElement === document.body) {
    backButton.value?.focus({ preventScroll: true })
  }
}, { flush: 'post' })
const percent = ref<number | null>(null)
const processing = computed(() => percent.value === 100)
const sizeText = computed(() => {
  const bytes = review.value?.size ?? 0
  if (bytes < 1024) return `${bytes} B`
  return bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`
})
const progressText = computed(() => {
  if (processing.value) return props.isZh ? '服务器正在读取影像…' : 'Reading images on the server…'
  const status = props.isZh ? '正在上传' : 'Uploading'
  return percent.value == null
    ? (props.isZh ? '正在上传并读取影像…' : 'Uploading and reading images…')
    : `${status} ${percent.value}%`
})

let answer: ((confirmed: boolean) => void) | null = null
let active: AbortController | undefined

function confirm(): void {
  answer?.(true)
}

function cancel(): void {
  answer?.(false)
  active?.abort()
  if (freshTab.value) {
    dialog.value?.close?.()
    freshTab.value = null
  }
}

function updateProgress(event: DicomUploadProgress): void {
  if (!event.total) return
  percent.value = Math.min(100, Math.floor(100 * event.loaded / event.total))
}

// Hold the file handles only until this selection is submitted or dismissed.
async function upload(
  files: DicomUploadItem[],
  origin: string,
  send: typeof postDicomUpload,
  ownerSignal?: AbortSignal
): Promise<LoadFolderResponse | null> {
  if (!files.length || active || freshTab.value || ownerSignal?.aborted) return null
  const url = new URL(origin, window.location.href)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid server')
  }
  const owner = getWorkspaceId()
  const request = new AbortController()
  active = request
  ownerSignal?.addEventListener('abort', cancel, { once: true })
  try {
    const destination = origin.replace(/\/$/, '') + '/api/v1'
    const retention = uploadRetention(props.seriesList ?? [], destination)
    retainDuplicates.value = true
    review.value = {
      retention,
      origin: url.href.replace(/\/$/, ''),
      count: files.length,
      size: files.reduce((bytes, item) => bytes + item.file.size, 0)
    }
    await nextTick()
    if (request.signal.aborted || !dialog.value) return null
    const modal = dialog.value
    if (modal.showModal) modal.showModal()
    else modal.open = true
    const approved = await new Promise<boolean>(resolve => { answer = resolve })
    answer = null
    if (!approved || request.signal.aborted) return null
    sending.value = true
    const status = await viewerRuntime.getBackendStatus()
    if (request.signal.aborted) return null
    if (status.origin !== origin || getWorkspaceId() !== owner) throw new Error('Upload destination changed')
    const selected = retainDuplicates.value ? retention : undefined
    if (selected) {
      const current = uploadRetention(props.seriesList ?? [], destination)
      const visible = new Set(current?.seriesIds)
      if (selected.revision !== current?.revision || selected.seriesIds.some(id => !visible.has(id))) {
        throw new Error('Upload selection changed')
      }
    }
    const config = {
      ...pinWorkspaceRequest({ origin, workspace: owner }, request.signal),
      ...webUploadTransport(url)
    }
    const progress = (event: DicomUploadProgress) => {
      if (request === active && !request.signal.aborted) updateProgress(event)
    }
    // Sample after confirmation and ownership checks, even if retention was unchecked.
    const groups = props.getUploadViewGroups?.()
    const result = groups?.length
      ? await send(files, config, progress, selected, groups)
      : selected ? await send(files, config, progress, selected) : await send(files, config, progress)
    if (request.signal.aborted || getWorkspaceId() !== owner) return null
    const latest = await viewerRuntime.getBackendStatus()
    return request.signal.aborted || latest.origin !== origin || getWorkspaceId() !== owner ? null : result
  } catch (error) {
    if (request.signal.aborted) return null
    const response = (error as AxiosError<{ detail?: { code?: string; reason?: string } }> | null)?.response
    if (response?.status !== 409 || response.data?.detail?.code !== 'upload-source-conflict'
      || !['https:', 'http:'].includes(location.protocol)) throw error
    // A reload retains this workspace. Keep only the local app URL while
    // the dialog remains open. Release the file selection and request now.
    const latest = await viewerRuntime.getBackendStatus()
    if (request.signal.aborted || latest.origin !== origin || getWorkspaceId() !== owner) return null
    freshTab.value = {
      url: location.origin + location.pathname,
      protectsEdits: response.data.detail.reason === 'view-edits'
    }
    return null
  } finally {
    ownerSignal?.removeEventListener('abort', cancel)
    if (!freshTab.value) dialog.value?.close?.()
    answer = null
    active = undefined
    sending.value = false
    percent.value = null
    review.value = null
  }
}

onBeforeUnmount(cancel)
defineExpose({ upload, isOpen })
</script>

<template>
  <dialog
    v-if="isOpen" ref="dialog" aria-labelledby="web-upload-heading"
    class="web-upload" data-testid="web-upload-review" @cancel.prevent="cancel"
  >
    <h2 v-if="freshTab" id="web-upload-heading">{{ isZh ? '影像来源冲突' : 'Conflicting image sources' }}</h2>
    <h2 v-else id="web-upload-heading">{{ isZh ? '上传到影像服务器' : 'Upload to imaging server' }}</h2>
    <div v-if="freshTab" class="web-upload__content" role="alert">
      <p v-if="freshTab.protectsEdits">{{ isZh
        ? '载入这批文件会关闭带有测量或标注的视图，已停止载入。请保留当前标签页，核对原片后在新标签页选择完整序列。两个标签页使用不同的服务端工作区。'
        : 'Loading these files would close a view with measurements or annotations. Keep this tab open. Check the originals and select the full series in a new tab with a separate server workspace.' }}</p>
      <p v-else>{{ isZh
        ? '同一影像标识对应不同版本的文件。当前影像未变。请核对原片，在新标签页选择完整序列。'
        : 'Files with the same image ID differ. Your images are unchanged. Check the originals and select the full series in a new tab.' }}</p>
    </div>
    <div v-else-if="review" class="web-upload__content">
      <div class="web-upload__source">
        <p class="web-upload__destination" data-testid="web-upload-origin">{{ review.origin }}</p>
        <p class="web-upload__summary">
          {{ isZh ? `${review.count} 个文件` : `${review.count} ${review.count === 1 ? 'file' : 'files'}` }} · {{ sizeText }}
        </p>
      </div>
      <template v-if="sending">
        <p role="status">{{ progressText }}</p>
        <progress :value="processing ? undefined : percent ?? undefined" max="100" :aria-label="progressText"></progress>
        <p>{{ isZh ? '停止等待无法撤回服务器已收到的数据。' : 'Stopping cannot remove data the server has received.' }}</p>
      </template>
      <template v-else>
        <p>{{ isZh
          ? '原文件和相对路径可能含患者信息。请核对服务器，仅上传获准分享的影像。'
          : 'Files and paths may contain patient information. Verify the server and upload only with permission.' }}</p>
        <p v-if="mayReplaceImages" id="web-upload-replacement">{{ isZh
          ? '替换影像可能关闭相关视图，请先保存需要保留的结果。'
          : 'Replacing images may close related views. Save any results you want to keep first.' }}</p>
        <template v-if="review.retention">
          <label class="web-upload__option">
            <input v-model="retainDuplicates" type="checkbox" aria-describedby="web-upload-retain-note" data-testid="web-upload-retain" />
            {{ isZh ? '重复文件保留已载入的完整序列' : 'Keep loaded series intact for duplicate files' }}
          </label>
          <p id="web-upload-retain-note">{{ isZh
            ? '仅适用于同一来源且内容完全相同的文件。关闭后仅载入本次所选文件。旧版服务器可能不支持此选项。'
            : 'Only identical files from the same source qualify. Uncheck to load only the selected files. Older servers may not support this option.' }}</p>
        </template>
      </template>
    </div>
    <footer>
      <button ref="backButton" autofocus type="button" data-testid="web-upload-cancel" @click="cancel">
        {{ freshTab ? (isZh ? '返回' : 'Back') : sending ? (isZh ? '停止等待' : 'Stop waiting') : (isZh ? '取消' : 'Cancel') }}
      </button>
      <a v-if="freshTab" :href="freshTab.url" class="web-upload__submit" data-testid="web-upload-open-tab"
        target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
        {{ isZh ? '在新标签页打开' : 'Open in new tab' }}
      </a>
      <button v-else-if="!sending" type="button" class="web-upload__submit" data-testid="web-upload-confirm"
        :aria-describedby="mayReplaceImages ? 'web-upload-replacement' : undefined" @click="confirm">
        {{ isZh ? '确认上传' : 'Upload' }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.web-upload {
  position: fixed;
  inset: 0;
  z-index: 100;
  box-sizing: border-box;
  width: min(370px, calc(100% - 28px));
  max-height: calc(100dvh - 24px - env(safe-area-inset-top) - env(safe-area-inset-bottom));
  margin: auto;
  padding: 18px;
  border: 1px solid var(--theme-border-strong);
  border-radius: 12px;
  background: var(--theme-surface-panel-solid);
  color: var(--theme-text-secondary);
  font-size: 14px;
  line-height: 1.45;
  overflow: auto;
  overscroll-behavior: contain;
  touch-action: pan-y;
}
.web-upload::backdrop { background: rgb(0 0 0 / 66%); }
.web-upload[open] { display: flex; flex-direction: column; }
.web-upload__content { min-height: 0; overflow: auto; overscroll-behavior: contain; }
.web-upload__option { display: flex; gap: 9px; align-items: center; min-height: 44px; color: var(--theme-text-primary); cursor: pointer; }
.web-upload__option input { flex: 0 0 auto; height: 20px; width: 20px; accent-color: var(--theme-accent); }
.web-upload h2 { margin: 0; font-size: 17px; color: var(--theme-text-primary); }
.web-upload p { margin: 9px 0; }
.web-upload__destination { overflow-wrap: anywhere; color: var(--theme-accent); }
.web-upload__summary { font-weight: 700; color: var(--theme-text-primary); }
.web-upload progress { width: 100%; accent-color: var(--theme-accent); }
.web-upload footer { display: flex; flex-shrink: 0; gap: 10px; margin-top: 16px; }
.web-upload a { display: grid; place-items: center; text-align: center; text-decoration: none; }
.web-upload a, .web-upload button {
  box-sizing: border-box;
  flex: 1;
  padding: 6px;
  border: 1px solid var(--theme-border-strong);
  border-radius: 8px;
  min-height: 44px;
  background: var(--theme-surface-card);
  color: var(--theme-text-primary);
  font-weight: 700;
}
.web-upload .web-upload__submit {
  background: color-mix(in srgb, var(--theme-accent) 26%, var(--theme-surface-card));
  border-color: var(--theme-accent);
}
@media (max-height: 360px) {
  .web-upload { width: min(560px, calc(100% - 24px - env(safe-area-inset-left) - env(safe-area-inset-right))); padding: 12px; line-height: 1.3; }
  .web-upload__source { display: flex; flex-wrap: wrap; column-gap: 12px; justify-content: space-between; }
  .web-upload p { margin-block: 4px; }
  .web-upload__source p { margin-bottom: 0; }
  .web-upload footer { margin-top: 10px; }
}
</style>
