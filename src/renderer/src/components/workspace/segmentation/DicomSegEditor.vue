<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { VDialog } from 'vuetify/components'
import { segProblemMessage } from './dicomSegMessages'
import { protectBackendWork } from '../../../composables/workspace/core/backendRestart'
import { isAxiosError } from 'axios'
import DicomSegCanvas from './DicomSegCanvas.vue'
import { InvalidSegExportError, openSegSource, type SegInfo, type SegSlice } from '../../../services/dicomSeg'

import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { captureExportDirectory, saveBinaryFile } from '../../../platform/exporting'
import type { SegEdit } from '../../../composables/segmentation/dicomSegEdits'

const props = defineProps<{ seriesId: string; instanceCount: number }>()
const emit = defineEmits<{ close: [] }>()
const { locale, exportPreference } = useUiPreferences()
const text = (zh: string, en: string) => locale.value === 'zh-CN' ? zh : en
const source = openSegSource(props.seriesId)
const info = shallowRef<SegInfo | null>(null)
const slice = shallowRef<SegSlice | null>(null)
const instance = ref(0), index = ref(0), segment = ref(0), instanceCount = ref(Math.max(1, props.instanceCount))
const diameter = ref(1), selectedOnly = ref(false)
const paint = ref(true), drawing = ref(false), saving = ref(false), loading = ref(false)
const message = ref(''), error = ref('')
const pending = ref<'close' | number | null>(null)
const history = shallowRef<SegEdit[][]>([])
const cursor = ref(0)
const savedStroke = shallowRef<SegEdit[] | null>(null)
const lastStroke = computed(() => history.value[cursor.value - 1] ?? null)
const dirty = computed(() => lastStroke.value !== savedStroke.value)
const edits = computed(() => history.value.slice(0, cursor.value).flat())
const readOnly = computed(() => saving.value || drawing.value || loading.value)
protectBackendWork(() => dirty.value || readOnly.value)
let documentRead: AbortController | null = null, sliceRead: AbortController | null = null
const lifetime = new AbortController()

function errorMessage(cause: unknown) {
  if (cause instanceof InvalidSegExportError) return text('影像服务返回了无效的 DICOM SEG 文件。', cause.message)
  if (!isAxiosError(cause)) return cause instanceof Error ? cause.message : String(cause)
  let data = cause.response?.data
  if (data instanceof ArrayBuffer) {
    try { data = JSON.parse(new TextDecoder().decode(data)) } catch { data = null }
  }
  return segProblemMessage(cause.response?.status, data?.detail, locale.value === 'zh-CN')
}
async function readSlice(next: number) {
  const doc = info.value
  if (!doc) return
  sliceRead?.abort()
  const request = sliceRead = new AbortController()
  index.value = next
  slice.value = null
  error.value = ''
  loading.value = true
  try {
    const result = await source.slice(instance.value, next, doc.revision, request.signal)
    if (!request.signal.aborted) slice.value = result
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}
async function open(next: number) {
  documentRead?.abort()
  sliceRead?.abort()
  const request = documentRead = new AbortController()
  instance.value = next
  info.value = null; slice.value = null; loading.value = true
  history.value = []; cursor.value = 0; savedStroke.value = null
  error.value = ''; message.value = ''
  try {
    const doc = await source.open(next, request.signal)
    if (request.signal.aborted) return
    info.value = doc; instanceCount.value = doc.instanceCount
    segment.value = doc.segments[0].number
    await readSlice(doc.initialSlice)
  } catch (cause) {
    if (!request.signal.aborted) { error.value = errorMessage(cause); loading.value = false }
  }
}
function perform(intent: 'close' | number) {
  pending.value = null
  if (intent === 'close') emit('close')
  else void open(intent)
}
function request(intent: 'close' | number) {
  if (drawing.value || saving.value) return
  if (dirty.value) pending.value = intent
  else perform(intent)
}
function selectInstance(event: Event) {
  const field = event.target as HTMLSelectElement
  const next = Number(field.value)
  field.value = String(instance.value)
  if (next !== instance.value) request(next)
}
function record(stroke: SegEdit[]) {
  history.value = [...history.value.slice(0, cursor.value), stroke]
  cursor.value = history.value.length
  message.value = ''
}
async function save() {
  if (!info.value || readOnly.value || !slice.value) return
  saving.value = true; error.value = ''; message.value = ''
  try {
    const preference = { ...exportPreference.value }
    const [directory, bytes] = await Promise.all([
      captureExportDirectory(preference),
      source.save(instance.value, info.value.revision, edits.value, lifetime.signal),
    ])
    const result = await saveBinaryFile({ data: bytes, fileName:'segmentation.dcm', mimeType:'application/dicom',
      preference, directory, signal:lifetime.signal })
    savedStroke.value = lastStroke.value
    message.value = result.mode === 'download' ? text('已开始下载 DICOM SEG。','DICOM SEG download started.')
      : text('已保存 DICOM SEG','Saved DICOM SEG') + ' · ' + result.filePath
  } catch (cause) {
    if (!lifetime.signal.aborted) error.value = errorMessage(cause)
  } finally { saving.value = false }
}
function key(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    if (pending.value !== null) pending.value = null
    else request('close')
    return
  }
  if (!(event.ctrlKey || event.metaKey) || readOnly.value || pending.value !== null) return
  if (event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey && cursor.value < history.value.length) cursor.value++
    else if (!event.shiftKey && cursor.value) cursor.value--
  }
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value) { event.preventDefault(); event.returnValue = '' }
}
onMounted(() => { void open(0); window.addEventListener('beforeunload', beforeUnload) })
onBeforeUnmount(() => {
  documentRead?.abort(); sliceRead?.abort(); lifetime.abort()
  window.removeEventListener('beforeunload', beforeUnload)
})
</script>

<template>
  <VDialog :model-value="true" persistent :max-width="1240" :aria-label="text('DICOM SEG 编辑器','DICOM SEG editor')">
    <section class="seg-editor" data-testid="seg-editor" @keydown="key">
      <header>
        <div><h2>{{ text('DICOM SEG 编辑器','DICOM SEG editor') }}</h2><small v-if="info">{{ info.sourceDescription }}</small></div>
        <button data-testid="seg-close" :disabled="saving || drawing" @click="request('close')">{{ text('关闭','Close') }}</button>
      </header>
      <div class="seg-tools">
        <label v-if="instanceCount > 1">{{ text('实例','Instance') }}
          <select data-testid="seg-instance" :value="instance" :disabled="saving || drawing" @change="selectInstance">
            <option v-for="n in instanceCount" :key="n" :value="n-1">{{ n }} / {{ instanceCount }}</option>
          </select>
        </label>
        <template v-if="info">
          <label>{{ text('分段','Segment') }}
            <select v-model.number="segment" data-testid="seg-segment" :disabled="readOnly">
              <option v-for="s in info.segments" :key="s.number" :value="s.number">{{ s.number }} · {{ s.label }}</option>
            </select>
          </label>
          <span class="seg-swatch" :style="{backgroundColor:info.segments.find(s => s.number === segment)?.color}"></span>
          <label>{{ text('笔刷直径','Brush diameter') }}
            <select v-model.number="diameter" data-testid="seg-diameter" :disabled="readOnly">
              <option v-for="d in [1,3,5,9]" :key="d" :value="d">{{ d }} px</option>
            </select>
          </label>
          <label><input v-model="selectedOnly" type="checkbox" data-testid="seg-selected-only" :disabled="drawing" />{{ text('只看所选分段','Show selected segment only') }}</label>
          <button data-testid="seg-brush" :aria-pressed="paint" :disabled="readOnly" @click="paint=true">{{ text('画笔','Brush') }}</button>
          <button data-testid="seg-erase" :aria-pressed="!paint" :disabled="readOnly" @click="paint=false">{{ text('擦除','Erase') }}</button>
          <button data-testid="seg-undo" :disabled="readOnly || !cursor" @click="cursor--">{{ text('撤销','Undo') }}</button>
          <button data-testid="seg-redo" :disabled="readOnly || cursor >= history.length" @click="cursor++">{{ text('重做','Redo') }}</button>
          <button class="seg-export" data-testid="seg-export" :disabled="readOnly || !slice" @click="save">{{ saving ? text('正在导出…','Exporting…') : text('导出 DICOM SEG','Export DICOM SEG') }}</button>
        </template>
      </div>
      <div class="seg-images">
        <DicomSegCanvas v-if="info && slice" :info="info" :slice="slice" :slice-index="index" :segment="segment" :paint="paint"
          :edits="edits" :diameter="diameter" :selected-only="selectedOnly" :disabled="saving || pending !== null" :label="text('分割编辑画布','Segmentation editing canvas')"
          @drawing="drawing=$event" @stroke="record" @invalid-image="slice=null; error=text('无法解码源影像。','Could not decode the source image.')" />
        <span v-else-if="loading" role="status">{{ text('正在加载影像…','Loading image…') }}</span>
      </div>
      <footer v-if="info">
        <button :disabled="drawing || saving || !index" @click="readSlice(index-1)">{{ text('上一层','Previous') }}</button>
        <label>{{ text('切片','Slice') }} {{ index+1 }} / {{ info.slices }}
          <input data-testid="seg-slice" type="range" :value="index" min="0" :max="info.slices-1" :disabled="drawing || saving"
            @input="readSlice(Number(($event.target as HTMLInputElement).value))" />
        </label>
        <button :disabled="drawing || saving || index+1 >= info.slices" @click="readSlice(index+1)">{{ text('下一层','Next') }}</button>
      </footer>
      <div v-if="error" class="seg-feedback" role="alert">
        {{ text('操作失败','Operation failed') }} · {{ error }}
        <button :disabled="saving" @click="request(instance)">{{ text('重新加载','Reload') }}</button>
      </div>
      <div v-else-if="message" class="seg-feedback" role="status">{{ message }}</div>
      <VDialog :model-value="pending !== null" persistent :max-width="420">
        <div v-if="pending !== null" class="seg-confirm" role="alertdialog" :aria-label="text('放弃未导出的修改？','Discard unexported changes?')" @keydown.esc.stop.prevent="pending=null">
        <div><strong>{{ text('放弃未导出的修改？','Discard unexported changes?') }}</strong>
          <p>{{ text('尚未导出的画笔和擦除操作将丢失。','Your unexported brush and eraser edits will be lost.') }}</p>
          <button data-testid="seg-keep" @click="pending=null">{{ text('继续编辑','Keep editing') }}</button>
          <button data-testid="seg-discard" @click="perform(pending)">{{ text('放弃修改','Discard changes') }}</button>
        </div>
        </div>
      </VDialog>
    </section>
  </VDialog>
</template>

<style scoped>
.seg-editor { position:relative; display:flex; flex-direction:column; max-height:92dvh; min-height:0;
  color:var(--theme-text-primary); background:var(--theme-surface-panel-solid); border:1px solid var(--theme-border-soft); border-radius:12px; overflow:auto; }
.seg-editor header,.seg-tools,.seg-editor footer,.seg-feedback { display:flex; align-items:center; gap:.65rem; flex-wrap:wrap; padding:.65rem 1rem; }
.seg-editor header { justify-content:space-between; }
.seg-editor h2 { font-size:1.05rem; font-weight:650; }
.seg-editor small { color:var(--theme-text-secondary); }
.seg-tools,.seg-editor footer { border-block:1px solid var(--theme-border-soft); }
.seg-editor button,.seg-editor select { border:1px solid var(--theme-border-soft); border-radius:5px; background:var(--theme-surface-card-soft); color:inherit; padding:.35rem .55rem; }
.seg-editor select option { color:var(--theme-text-primary); background:var(--theme-surface-panel-solid); }
.seg-editor button[aria-pressed=true],.seg-editor button.seg-export { background:var(--theme-active-surface); border-color:var(--theme-active-border); color:var(--theme-active-foreground); }
.seg-editor button:disabled { opacity:.45; }
.seg-editor label { display:inline-flex; align-items:center; gap:.4rem; }
.seg-swatch { width:1rem; height:1rem; border-radius:3px; }
.seg-export { margin-left:auto; }
.seg-images { height:min(58dvh,640px); min-height:130px; display:grid; background:#090c0e; }
.seg-images > span { place-self:center; color:#eee; }
.seg-editor footer { justify-content:center; }
.seg-editor footer input { width:clamp(5rem,25vw,20rem); }
.seg-feedback { font-size:.9rem; }
.seg-confirm { color:var(--theme-text-primary); }
.seg-confirm > div { background:var(--theme-surface-panel-solid); padding:1.25rem; border-radius:8px; }
.seg-confirm p { margin:.5rem 0 1rem; }
.seg-confirm button { padding:.4rem .65rem; border:1px solid var(--theme-border-soft); border-radius:5px; }
.seg-confirm button+button { margin-left:.5rem; }
</style>
