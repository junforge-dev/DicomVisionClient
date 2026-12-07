<script setup lang="ts">
import {onMounted,ref} from 'vue'
import AppIcon from '../../AppIcon.vue'
defineProps<{html:string;title:string;zh:boolean}>()
const emit=defineEmits<{close:[];error:[]}>()
const dialog=ref<HTMLDialogElement|null>(null), frame=ref<HTMLIFrameElement|null>(null), ready=ref(false)
onMounted(()=>dialog.value?.showModal())
async function handleLoad() {
  const doc=frame.value?.contentDocument
  if (!doc?.body.childElementCount) return
  try {
    await Promise.all(Array.from(doc.images,img=>img.decode()))
    await doc.fonts.ready
    if (frame.value?.contentDocument===doc) ready.value=true
  } catch {emit('error');dialog.value?.close()}
}
function print() { if (ready.value) frame.value?.contentWindow?.print() }
</script>
<template>
  <Teleport to="body">
    <dialog ref="dialog" class="qa-print-dialog" :aria-label="title" @close="emit('close')">
      <header>
        <strong>{{ title }}</strong>
        <button type="button" :disabled="!ready" @click="print"><AppIcon name="print" :size="16" /> {{ zh ? '打印 / 保存 PDF' : 'Print / Save PDF' }}</button>
        <button type="button" autofocus :aria-label="zh ? '关闭报告预览' : 'Close report preview'" @click="dialog?.close()"><AppIcon name="close" :size="16" /></button>
      </header>
      <iframe ref="frame" :title="title" :srcdoc="html" sandbox="allow-same-origin allow-modals" @load="handleLoad" />
    </dialog>
  </Teleport>
</template>
<style scoped>
header,button {display:flex;align-items:center;gap:6px}
button {padding:4px 7px;border:1px solid var(--theme-border-soft);border-radius:4px;color:var(--theme-text-primary);background:var(--theme-surface-panel);cursor:pointer}
button:disabled {opacity:.5}
.qa-print-dialog { padding:0; margin:auto; width:min(760px,96vw); height:min(800px,90dvh); border:1px solid var(--theme-border-soft); background:var(--theme-surface-panel); color:var(--theme-text-primary) }
.qa-print-dialog[open] { display:flex; flex-direction:column }
.qa-print-dialog::backdrop { background:#0009 }
header { padding:8px 12px }
strong { flex:1 }
iframe { width:100%; flex:1; border:0; background:white }
</style>
