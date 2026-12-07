<script setup lang="ts">
import {computed, nextTick, ref, watch} from 'vue'
import {useUiLocale} from '../../../composables/ui/useUiLocale'
import {useRampQa} from '../../../composables/qa/useRampQa'
import {rampBoxFields, rampBoxCorners, type RampBox} from '../../../composables/qa/rampRect'

const qa=useRampQa()
const {locale}=useUiLocale()
const zh=computed(()=>locale.value==='zh-CN')
const fields=[
  {key:'centerX',zh:'中心 X (列，px)',en:'Center X (column, px)'},
  {key:'centerY',zh:'中心 Y (行，px)',en:'Center Y (row, px)'},
  {key:'widthMm',zh:'宽度 (mm)',en:'Width (mm)'},
  {key:'heightMm',zh:'高度 (mm)',en:'Height (mm)'}
] as const
const model=computed(()=>{
  const p=qa?.plane.value
  return p ? rampBoxFields(p,qa?.entry.value?.request.pixelCorners) : null
})
const identity=computed(()=>{
  const p=qa?.plane.value, item=qa?.entry.value
  return JSON.stringify([qa?.target.value?.key,p?.width,p?.height,p?.spacingXyMm,item?.id,item?.revision,
    item?.request.pixelCorners,qa?.settings.value.direction,qa?.dragging.value])
})
const draft=ref<RampBox|null>(null), openedFor=ref('')
const form=ref<HTMLFormElement|null>(null)
watch(identity,()=>{draft.value=null},{flush:'sync'})
const enabled=computed(()=>!!model.value && !qa?.dragging.value && qa?.available())
const corners=computed(()=>{
  const p=qa?.plane.value
  return p && draft.value && openedFor.value===identity.value
    ? rampBoxCorners(p,draft.value,qa!.settings.value.direction) : null
})
async function open() {
  if (!enabled.value || !model.value) return
  openedFor.value=identity.value
  draft.value={...model.value}
  await nextTick()
  form.value?.querySelector('input')?.select()
}
function apply() {
  const region=corners.value
  if (!qa || !region || !qa.available() || qa.dragging.value) return
  const id=qa.entry.value?.id
  draft.value=null
  if (id==null) void qa.draw(region)
  else void qa.edit(id,region)
}
</script>

<template>
  <button v-if="!draft" type="button" class="geometry-open" :disabled="!enabled"
    :title="!model ? (zh?'需要有效的患者像素间距':'Patient pixel spacing required') : undefined"
    @click="open">{{ zh?'设置选框几何':'Set ROI geometry' }}</button>
  <form v-else ref="form" data-testid="ramp-geometry" @submit.prevent="apply" @keydown.esc.stop.prevent="draft=null">
    <label v-for="f in fields" :key="f.key">{{ zh?f.zh:f.en }}
      <input v-model.number="draft[f.key]" type="number" step="any" required/>
    </label>
    <p v-if="!corners" role="status">{{ zh?'选框须在图内，剖面至少含 8 个像素中心。':'Keep the ROI inside the image with at least 8 pixel centers along the profile.' }}</p>
    <div class="actions">
      <button type="button" @click="draft=null">{{ zh?'取消':'Cancel' }}</button>
      <button type="submit" :disabled="!enabled || !corners">{{ zh?'应用并计算':'Apply and calculate' }}</button>
    </div>
  </form>
</template>

<style scoped>
form { display:grid; gap:6px; padding-block:5px; }
label { display:grid; grid-template-columns:1fr minmax(0, 45%); align-items:center; gap:4px; font-size:12px; }
input,button { border:1px solid var(--theme-border-soft); border-radius:4px; color:inherit; background:var(--theme-surface-panel-strong-solid); padding:5px; min-width:0; }
.actions { display:flex; flex-wrap:wrap; gap:6px; justify-content:flex-end; }
button:disabled { opacity:.55; }
p { margin:0; font-size:12px; color:var(--theme-status-warning-text); }
</style>
