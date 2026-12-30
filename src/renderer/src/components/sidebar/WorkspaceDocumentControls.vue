<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { WORKSPACE_DOCUMENT } from '../../composables/workspace/core/workspaceDocumentAccess'
import { isMeasuredWorkspaceVersion, MAX_WORKSPACE_DOCUMENT_BYTES } from '../../rendering/workspace/workspaceDocument'
import { saveBinaryFile } from '../../platform/exporting'
import AppIcon from '../AppIcon.vue'

const props = defineProps<{ zh: boolean; platform: 'web' | 'desktop' }>()
const t = (zh: string, en: string) => props.zh ? zh : en
const access = inject(WORKSPACE_DOCUMENT, null)
const input = ref<HTMLInputElement | null>(null)
const working = ref(false)
const writingFile = ref(false)
const disabled = computed(() => !access || access.busy.value || working.value)
const pending = ref<string | null>(null)
let epoch = 0
let owner = access?.scope()
let transfer: number | null = null
let picker: number | null = null
const messages = {
  saved: ['工作区文档已保存。', 'Workspace document saved.'],
  restored: ['工作区文档已恢复。', 'Workspace document restored.'],
  'workspace-tabs-open': ['请先关闭所有标签页，再打开工作区文档。', 'Close all tabs before opening a workspace document.'],
  'workspace-source-ambiguous': ['有多个序列与原始数据匹配。请移除重复的序列，然后重新打开文档。', 'A source matches more than one series. Remove duplicates and reopen the document.'],
  'workspace-changed': ['工作区已更改，请重新操作。', 'The workspace changed. Start again.'],
  'workspace-busy': ['工作区正忙，请稍后重试。', 'The workspace is busy. Try again later.'],
  'workspace-unavailable': ['工作区当前不可用。', 'The workspace is unavailable.'],
  'workspace-stack-unavailable': ['此 2D 页尚未就绪，或含有工作区文档不支持的设置、测量或标注。未保存文档。', 'This 2D tab is not ready or contains unsupported settings, measurements or annotations. No document was saved.'],
  'workspace-measurement-conflict': ['文档中的测量与本地编辑冲突。未覆盖已有测量。', 'The document conflicts with a local measurement. Existing measurements were not overwritten.'],
  'workspace-measurement-source': ['多个已导入序列共用测量标识。请只保留已核对的原片，然后重试。', 'Imported series share a measurement identity. Keep only the verified originals and retry.'],
  'workspace-measurement-plane': ['无法将测量与原始切片的几何对应。请核对原片和测量。', 'A measurement could not be matched to its source plane. Check the originals and measurements.'],
  'workspace-measurement-storage': ['无法读写本地测量记录。请检查浏览器存储。', 'Local measurement storage could not be read or written. Check browser storage.'],
  'workspace-measurement-budget': ['文档超过可处理的测量上限。', 'This document exceeds the supported measurement limit.'],
  'workspace-measurement-rollback': ['恢复中断，本地记录也发生了变化。请先核对已有测量，再重试。', 'Restore was interrupted and local records changed. Review local measurements before retrying.'],
  'workspace-too-large': ['工作区文档过大。', 'Workspace document is too large.'],
  'workspace-invalid': ['工作区文档无效或不受支持。', 'Invalid or unsupported workspace document.'],
  saveFailed: ['无法保存工作区文档。', 'Could not save the workspace document.'],
  locateFailed: ['未能加载原始数据文件夹。', 'Could not load the originals folder.']
} as const
const status = ref<keyof typeof messages | null>(null)
const message = computed(() => status.value ? messages[status.value][props.zh ? 0 : 1] : '')
const label = computed(() => t('工作区文档', 'Workspace document'))
const scopeHint = computed(() => t(
  'v1 记录序列列表和 TAG 页。v2 还记录数值 Stack 的切片和显示设置。v3 还保存可编辑测量，含测量坐标。v4 仅用于保存手动调整过的测量标签位置。不含原始 DICOM 文件。不支持文字标注；旧版图像 Stack 和其他视图会阻止保存。打开文档前请关闭所有标签页。',
  'v1 records the series list and TAG tabs. v2 adds the slice and display settings for numeric Stack tabs. v3 also saves editable measurements, including coordinates. v4 is used only for manually set label positions. Original DICOM files are not included. Text annotations are not supported. Legacy image Stack and other views block saving. Close all tabs before opening a document.'))
const saveLabel = computed(() => t('保存工作区文档', 'Save workspace document'))
const openLabel = computed(() => t('打开工作区文档', 'Open workspace document'))
const locateLabel = computed(() => props.platform === 'web'
  ? t('上传文件夹', 'Upload folder') : t('选择文件夹', 'Choose folder'))

function clear() {
  const cancelTransfer = transfer !== null
  transfer = null
  epoch++
  owner = access?.scope()
  picker = null
  pending.value = null
  status.value = null
  working.value = false
  writingFile.value = false
  if (input.value) input.value.value = ''
  if (cancelTransfer) access?.cancel()
}
watch(() => access?.scope(), clear, { flush: 'sync' })
// Release ownership as soon as the provider finishes, before another caller can start.
watch(() => access?.busy.value, busy => { if (!busy) transfer = null }, { flush: 'sync' })
onBeforeUnmount(clear)

function current(ticket: number | null) {
  if (ticket !== epoch) return false
  if (owner === access?.scope()) return true
  clear()
  return false
}
async function runTransfer<T>(ticket: number, operation: () => Promise<T>): Promise<T> {
  if (access?.busy.value) throw new Error('workspace-busy')
  transfer = ticket
  try {
    const result = operation()
    // Validation can reject without ever acquiring the provider's transfer.
    if (!access?.busy.value && transfer === ticket) transfer = null
    return await result
  }
  finally { if (transfer === ticket) transfer = null }
}
function code(error: unknown) { return error instanceof Error ? error.message : '' }
function report(error: unknown, fallback: keyof typeof messages) {
  const key = code(error)
  status.value = key.startsWith('workspace-') && Object.hasOwn(messages, key) ? key as keyof typeof messages : fallback
}
async function save() {
  if (!access?.canSave.value || disabled.value) return
  clear()
  const ticket = epoch
  working.value = true
  try {
    const text = await runTransfer(ticket, access.save)
    if (!current(ticket)) return
    const version = JSON.parse(text).version
    if (isMeasuredWorkspaceVersion(version)) {
      const contents = version === 4
        ? t('测量坐标、手动设置的标签位置和来源指纹', 'measurement geometry, manual label positions and source fingerprints')
        : t('测量类型、坐标和来源指纹', 'measurement geometry and source fingerprints')
      if (!window.confirm(t(
        `文件将包含此工作区的${contents}，不含影像像素。请按影像数据妥善保管。继续保存？`,
        `Save ${contents} in this file? It contains no image pixels. Handle it as imaging data.`))) return
    }
    if (!current(ticket)) return
    writingFile.value = true
    await saveBinaryFile({ data: new TextEncoder().encode(text), fileName: 'dicomvision-workspace.json',
      mimeType: 'application/json', preference: { locationMode: 'default' } })
    if (current(ticket)) status.value = 'saved'
  } catch (error) {
    if (current(ticket)) report(error, 'saveFailed')
  } finally {
    if (current(ticket)) { working.value = false; writingFile.value = false }
  }
}
function open() {
  if (disabled.value) return
  clear()
  picker = epoch
  input.value?.click()
}
async function restore(text: string, ticket: number) {
  if (!access || !current(ticket)) return
  pending.value = null
  status.value = null
  try {
    await runTransfer(ticket, () => access.restore(text))
    if (current(ticket)) status.value = 'restored'
  } catch (error) {
    if (!current(ticket)) return
    if (code(error) === 'workspace-source-missing') pending.value = text
    else report(error, 'workspace-unavailable')
  }
}
async function read(event: Event) {
  const el = event.currentTarget as HTMLInputElement
  const file = el.files?.[0], ticket = picker
  picker = null
  el.value = ''
  if (!file || disabled.value || ticket === null || !current(ticket)) return
  working.value = true
  try {
    if (file.size > MAX_WORKSPACE_DOCUMENT_BYTES) throw new Error('workspace-too-large')
    await restore(await file.text(), ticket)
  } catch (error) {
    if (current(ticket)) report(error, 'workspace-unavailable')
  } finally { if (current(ticket)) working.value = false }
}
async function retry() {
  if (disabled.value || pending.value === null || !current(epoch)) return
  const ticket = epoch
  working.value = true
  try { await restore(pending.value, ticket) }
  finally { if (current(ticket)) working.value = false }
}
async function locate() {
  if (!access || disabled.value || pending.value === null || !current(epoch)) return
  const ticket = epoch
  working.value = true
  status.value = null
  try { await runTransfer(ticket, access.locate) }
  catch (error) {
    if (!current(ticket)) return
    const aborted = typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
    if (aborted || code(error) === 'workspace-cancelled') clear()
    else {
      if (code(error) === 'workspace-changed' || code(error) === 'workspace-tabs-open') clear()
      report(error, 'locateFailed')
    }
  } finally { if (current(ticket)) working.value = false }
}
</script>

<template>
  <section v-if="access" class="workspace-file" :aria-label="label">
    <div class="workspace-file__row">
      <details>
        <summary :title="scopeHint">{{ label }}</summary>
        <p>{{ scopeHint }}</p>
      </details>
      <button type="button" data-testid="workspace-file-open" :aria-label="openLabel" :title="openLabel" :aria-description="scopeHint" :disabled="disabled" @click="open">
        <AppIcon name="import" :size="16" />
      </button>
      <button type="button" data-testid="workspace-file-save" :aria-label="saveLabel" :title="saveLabel" :aria-description="scopeHint" :disabled="disabled || !access.canSave.value" @click="save">
        <AppIcon name="save" :size="16" />
      </button>
    </div>
    <input ref="input" type="file" hidden accept=".json" data-testid="workspace-file-input" @change="read" @cancel="clear">
    <p v-if="pending !== null" role="status">{{ platform === 'web'
        ? t('缺少原始 DICOM，工作区未更改。请选择原片文件夹，确认上传到影像服务器，然后重试。', 'Original DICOM files are missing. Workspace unchanged. Select the originals folder, confirm the upload to the imaging server and retry.')
        : t('缺少原始 DICOM，工作区未更改。请使用文件夹选择器选择原始数据，然后重试。', 'Original DICOM files are missing. Workspace unchanged. Use the folder picker to select the originals, then retry.') }}</p>
    <div v-if="pending !== null || (working && !writingFile)" class="workspace-file__row">
      <template v-if="pending !== null">
        <button type="button" data-testid="workspace-file-locate" :disabled="disabled" @click="locate">{{ locateLabel }}</button>
        <button type="button" data-testid="workspace-file-retry" :disabled="disabled" @click="retry">{{ t('重试', 'Retry') }}</button>
      </template>
      <button type="button" data-testid="workspace-file-discard" @click="clear">
        {{ pending !== null ? t('丢弃文档', 'Discard document') : t('取消', 'Cancel') }}
      </button>
    </div>
    <p v-if="message" role="status">{{ message }}</p>
  </section>
</template>

<style scoped>
.workspace-file { margin-top: 8px; border-top: 1px solid var(--theme-border-soft); padding-top: 6px; font-size: 12px; }
.workspace-file__row { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
details { flex: 1; min-width: 0; }
summary { cursor: pointer; font-weight: 600; }
p { margin: 4px 0; color: var(--theme-text-secondary); line-height: 1.4; }
button { display: inline-flex; align-items: center; justify-content: center; min-height: 30px; min-width: 30px;
  padding: 3px 6px; border: 1px solid var(--theme-border-soft); border-radius: 4px; color: var(--theme-text-primary); }
button:enabled { cursor: pointer; }
button:disabled { opacity: .5; }
button:focus-visible { outline: 2px solid var(--theme-accent); }
</style>
