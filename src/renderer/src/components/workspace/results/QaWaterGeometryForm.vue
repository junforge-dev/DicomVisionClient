<script setup lang="ts">
import { computed, inject, ref, watch } from 'vue'
import { WATER_CIRCLE } from '../../../composables/qa/waterCircle'
import { protectBackendWork } from '../../../composables/workspace/core/backendRestart'
import type { WaterGeometryEditor } from '../../../composables/qa/waterPhantomQa'
import AppIcon from '../../AppIcon.vue'

const props = defineProps<{editor:WaterGeometryEditor; zh:boolean; phantomDiameter?:number|null}>()
const circle = inject(WATER_CIRCLE,null)
const names = {center:['中心','Center'],left:['左','Left'],right:['右','Right'],top:['上','Top'],bottom:['下','Bottom'],noise:['噪声','Noise']}
const errors:Record<string,string> = {
  'The edited ROI extends outside the detected water phantom.':'取样圆超出水模边界，已保留原位置。',
  'Uniformity ROIs must not overlap.':'均匀性取样圆不能重叠，已保留原位置。',
  'Saved water layout was not restored. Showing automatic analysis.':'未能恢复已保存的水模布局，当前显示自动分析。',
  'Water layout could not be saved on this device.':'无法在本机保存水模布局。',
  'Saved water layout could not be removed.':'无法移除本机保存的水模布局。',
  'The edited ROI requires at least 16 pixels and all samples must be valid.':'取样圆需要至少 16 个像素且样本均有效，已保留原位置。',
  'Water ROI edit was not applied.':'未应用本次编辑，已保留原位置。'
}
const snapshotLabels = {
  none:['本层未保存','Not saved on this device'],saved:['已保存到本机','Saved on this device'],
  modified:['本层有未保存的更改','This slice has unsaved changes'],
  invalid:['本机记录无效','Invalid local record'],unavailable:['本层无法在本机保存','Local saving unavailable']
}
const water = ref<number|''>(''), noise = ref<number|''>(''), clearance = ref<number|''>(10)
const dirty = computed(() =>
  water.value !== (props.editor.settings?.waterDiameterMm ?? '') ||
  noise.value !== (props.editor.settings?.noiseDiameterMm ?? '') ||
  (clearance.value === '' ? 10 : clearance.value) !== (props.editor.settings?.edgeClearanceMm ?? 10))
protectBackendWork(() => dirty.value || circle?.snapshotState.value === 'modified')
function load() {
  water.value = props.editor.settings?.waterDiameterMm ?? ''
  noise.value = props.editor.settings?.noiseDiameterMm ?? ''
  clearance.value = props.editor.settings?.edgeClearanceMm ?? 10
}
watch([() => props.editor.viewId,() => props.editor.settings],load,{immediate:true})
function apply() {
  props.editor.apply({waterDiameterMm:water.value || null,noiseDiameterMm:noise.value || null,edgeClearanceMm:clearance.value === '' ? 10 : clearance.value})
}
function reset() {
  props.editor.apply()
  water.value = noise.value = ''
  clearance.value = 10
}
function automatic(ratio:number) {
  const auto = props.zh ? '自动' : 'Auto'
  return props.phantomDiameter ? auto+' · '+(props.phantomDiameter*ratio).toFixed(1) : auto
}
</script>
<template>
  <details class="qa-geometry">
    <summary>{{ zh ? '取样几何' : 'Sampling geometry' }}</summary>
    <form @submit.prevent="apply">
      <label v-if="circle?.available.value">{{ zh ? '编辑取样圆' : 'Edit sampling circle' }}
        <select v-model="circle.selectedId.value" :disabled="circle.busy.value || circle.dragging.value">
          <option value="">{{ zh ? '无' : 'None' }}</option>
          <template v-for="(labels,id) in names" :key="id">
            <option v-if="id === 'noise' ? editor.noise : id === 'center' ? editor.water : editor.uniformity" :value="id">{{ labels[zh ? 0 : 1] }}</option>
          </template>
        </select>
      </label>
      <span v-if="circle?.error.value" role="alert">{{ zh ? errors[circle.error.value] ?? circle.error.value : circle.error.value }}</span>
      <label v-if="editor.water">{{ zh ? '水模圆直径 (mm)' : 'Water diameter (mm)' }}<input v-model.number="water" type="number" min="2" step="any" :placeholder="automatic(.1)" /></label>
      <label v-if="editor.uniformity">{{ zh ? '边缘间距 (mm)' : 'Edge clearance (mm)' }}<input v-model.number="clearance" type="number" min="0" max="100" step="any" placeholder="10" /></label>
      <label v-if="editor.noise">{{ zh ? '噪声圆直径 (mm)' : 'Noise diameter (mm)' }}<input v-model.number="noise" type="number" min="2" step="any" :placeholder="automatic(.4)" /></label>
      <div><button type="submit" :disabled="circle?.busy.value || circle?.dragging.value">{{ editor.hasEdits ? (zh ? '重新布局本层' : 'Regenerate slice layout') : (zh ? '应用' : 'Apply') }}</button>
        <template v-if="circle">
          <button v-for="action in (['undo','redo'] as const)" :key="action" type="button"
            :disabled="!(action === 'undo' ? circle.canUndo.value : circle.canRedo.value)"
            :aria-label="action === 'undo' ? (zh ? '撤销本层取样圆编辑' : 'Undo slice ROI edit') : (zh ? '重做本层取样圆编辑' : 'Redo slice ROI edit')"
            :title="action === 'undo' ? (zh ? '撤销' : 'Undo') : (zh ? '重做' : 'Redo')" @click="circle[action]()"><AppIcon :name="action" :size="16" /></button>
        </template>
        <button type="button" :disabled="circle?.busy.value || circle?.dragging.value" :aria-label="zh ? '恢复自动几何' : 'Restore automatic geometry'" :title="zh ? '恢复自动几何' : 'Restore automatic geometry'" @click="reset"><AppIcon name="reset" :size="16" /></button></div>
      <div v-if="circle?.available.value" class="qa-geometry__record">
        <small role="status">{{ dirty ? (zh ? '参数尚未应用' : 'Unapplied parameters') : snapshotLabels[circle.snapshotState.value][zh ? 0 : 1] }}</small>
        <button type="button" :disabled="dirty || !circle.canSave.value" :title="zh ? '保存本层水模布局' : 'Save water layout on this device'"
          :aria-label="zh ? '保存本层水模布局' : 'Save water layout on this device'" @click="circle.save()"><AppIcon name="save" :size="16" /></button>
        <button v-if="circle.canForget.value" type="button" :title="zh ? '移除已保存的水模布局' : 'Forget saved water layout'"
          :aria-label="zh ? '移除已保存的水模布局' : 'Forget saved water layout'" @click="circle.forget()"><AppIcon name="trash" :size="16" /></button>
      </div>
    </form>
  </details>
</template>
<style scoped>
.qa-geometry { padding:8px 12px; font-size:12px }
summary, button { cursor:pointer }
form, label { display:grid; gap:6px }
form { margin-top:8px }
label { grid-template-columns:minmax(0,1fr) minmax(75px,40%); align-items:center }
input, select, button { min-width:0; padding:4px 6px; color:var(--theme-text-primary); background:var(--theme-surface-panel); border:1px solid var(--theme-border-soft); border-radius:4px }
form > div { display:flex; gap:6px; justify-content:flex-end }
.qa-geometry__record { align-items:center }
.qa-geometry__record small { margin-inline-end:auto }
</style>
