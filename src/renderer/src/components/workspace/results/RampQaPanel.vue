<script setup lang="ts">
import { useQaNumberFormat } from '../../../composables/qa/useQaNumberFormat'
import { computed, onScopeDispose, ref, watch } from 'vue'
import AppIcon from '../../AppIcon.vue'
import RampGeometryEditor from './RampGeometryEditor.vue'
import QaPrintPreview from './QaPrintPreview.vue'
import {rampCsv,rampPrintDocument,rampWarnings as warnings} from '../../../composables/qa/rampReport'
import { useRampQa } from '../../../composables/qa/useRampQa'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import {useUiPreferences} from '../../../composables/ui/useUiPreferences'
import {saveExportedFile} from '../../../platform/exporting'
import {RampFileError} from '../../../composables/qa/rampDocument'

const formatNumber = useQaNumberFormat()

const qa = useRampQa()
const {locale} = useUiLocale()
const zh = computed(()=>locale.value==='zh-CN')
const result = computed(()=>qa?.entry.value?.result)
const options = computed(()=>qa?.settings.value)
const angleDraft = ref('')
watch([() => qa?.target.value?.key, () => qa?.entry.value?.id, () => options.value?.angleDegrees],
  ([, , angle]) => { angleDraft.value = String(angle ?? 23) }, { immediate: true })
const {exportPreference}=useUiPreferences()
const fileInput=ref<HTMLInputElement|null>(null), busy=ref(false), fileError=ref('')
const printHtml=ref('')
const includeReferences=ref(false)
let disposed=false
onScopeDispose(()=>{disposed=true})
let restore:((file:File)=>Promise<void>)|undefined
const errorLabel=(e:unknown)=>e instanceof RampFileError ? e.label(zh.value) : String(e)
watch(()=>qa?.target.value?.key,()=>{fileError.value=''})
async function save() {
  if(!qa || busy.value) return
  busy.value=true; fileError.value=''
  try {
    await saveExportedFile({data:new TextEncoder().encode(qa.documentText()),fileName:'wire-ramp.qa.json',
      mimeType:'application/json',exportPreference:exportPreference.value})
  } catch(e) {fileError.value=errorLabel(e)} finally {busy.value=false}
}
async function report(format:'csv'|'print') {
  if(!qa || busy.value) return
  busy.value=true;fileError.value=''
  try {
    const rows=qa.reportRows()
    if(format==='print') {
      const refs=includeReferences.value ? await qa.reportReferences() : []
      if(!disposed) printHtml.value=rampPrintDocument(rows,zh.value,refs,formatNumber)
    }
    else await saveExportedFile({data:rampCsv(rows),fileName:'wire-ramp-report.csv',
      mimeType:'text/csv;charset=utf-8',exportPreference:exportPreference.value})
  } catch(e) {fileError.value=errorLabel(e)} finally {busy.value=false}
}
function pick() {
  if(!qa || !qa.available() || busy.value) return
  restore=qa.prepareRestore((legacy, replacing) => {
    const warning=legacy ? (zh.value
      ? '旧版线斜坡文件的像素和几何信息一致，但缺少患者归属信息。请先核对原检查。'
      : 'Image samples and geometry match. This older file cannot verify patient identity. Check the original study.') : ''
    const question=replacing
      ? (zh.value?'替换本视图的线斜坡结果？':'Replace the wire-ramp results in this view?')
      : (zh.value?'继续导入？':'Continue importing?')
    return window.confirm([warning,question].filter(Boolean).join('\n'))
  })
  fileInput.value?.click()
}
async function load(e:Event) {
  const input=e.target as HTMLInputElement,file=input.files?.[0], apply=restore
  input.value=''; restore=undefined
  if(!file || !apply) return
  busy.value=true; fileError.value=''
  try {await apply(file)} catch(err) {fileError.value=errorLabel(err)} finally {busy.value=false}
}
function angleChange(e:Event) {
  const input=e.target as HTMLInputElement, value=input.valueAsNumber
  if (value > 0 && value < 90 && value !== options.value?.angleDegrees) qa?.change({angleDegrees:value})
  angleDraft.value = String(options.value?.angleDegrees ?? 23)
  input.value = angleDraft.value
}
const chart = computed(()=>{
  const r=result.value
  if (!r) return null
  let lo=0,hi=0
  for (const values of [r.profile,r.fittedProfile ?? []]) for (const v of values) {
    lo=Math.min(lo,v); hi=Math.max(hi,v)
  }
  const path=(points:number[])=>points.map((v,i)=>`${i?'L':'M'}${(4+232*i/(points.length-1)).toFixed(2)},${(94-88*(v-lo)/(hi-lo||1)).toFixed(2)}`).join(' ')
  return {raw:path(r.profile),fit:r.fittedProfile ? path(r.fittedProfile) : '', span:(r.profile.length-1)*r.spacingMm}
})
</script>

<template>
  <section v-if="qa && options" class="ramp-panel" data-testid="ramp-result">
    <div class="file-actions">
      <button :title="zh?'保存本序列线斜坡结果':'Save series ramp results'" :disabled="busy || !qa.canSave.value" @click="save"><AppIcon name="save" :size="16"/></button>
      <button :title="zh?'打开线斜坡结果':'Open ramp results'" :disabled="busy || qa.dragging.value || !qa.available()" @click="pick"><AppIcon name="import" :size="16"/></button>
      <input ref="fileInput" hidden type="file" accept=".json,application/json" @change="load"/>
      <button :title="zh?'导出线斜坡 CSV':'Export ramp CSV'" :disabled="busy || !qa.canReport.value || !qa.available()" @click="report('csv')"><AppIcon name="export" :size="16"/>CSV</button>
      <button :title="zh?'预览线斜坡报告':'Preview ramp report'" :disabled="busy || !qa.canReport.value || !qa.available()" @click="report('print')"><AppIcon name="print" :size="16"/></button>
      <label :title="zh?'源像素可能含烧录的身份信息':'Source pixels may contain burned-in patient information'"><input v-model="includeReferences" type="checkbox" :disabled="busy"/>{{zh?'附源切片图':'Include source images'}}</label>
    </div>
    <p v-if="fileError" role="alert">{{fileError}}</p>
    <div v-if="qa.frame.value?.entries.length" class="records">
      <label>{{ zh?'选框':'ROI' }}
        <select :value="qa.frame.value.selected" @change="qa.select(Number(($event.target as HTMLSelectElement).value))">
          <option v-for="item in qa.frame.value.entries" :key="item.id" :value="item.id">ROI {{ item.id }}</option>
        </select>
      </label>
      <button :title="zh?'删除选框':'Delete ROI'" :aria-label="zh?'删除选框':'Delete ROI'" @click="qa.remove"><AppIcon name="trash" :size="16"/></button>
    </div>
    <label>{{ zh?'剖面方向':'Profile direction' }}
      <select :value="options.direction" @change="qa.change({direction:($event.target as HTMLSelectElement).value==='x'?'x':'y'})">
        <option value="x">{{ zh?'列向 X':'Columns X' }}</option><option value="y">{{ zh?'行向 Y':'Rows Y' }}</option>
      </select>
    </label>
    <label>{{ zh?'方法':'Method' }}
      <select :value="options.method" @change="qa.change({method:($event.target as HTMLSelectElement).value==='gaussian'?'gaussian':'half_height'})">
        <option value="half_height">{{ zh?'半高交点':'Half-height crossings' }}</option><option value="gaussian">{{ zh?'高斯拟合':'Gaussian fit' }}</option>
      </select>
    </label>
    <label>{{ zh?'线斜坡角度 (°)':'Wire angle (°)' }}
      <input :key="qa.target.value?.key + ':' + qa.entry.value?.id" type="number" min="0.01" max="89.99" step="any" :value="angleDraft"
        @input="angleDraft=($event.target as HTMLInputElement).value" @change="angleChange" @blur="angleChange"/>
    </label>
    <p v-if="qa.entry.value?.error" role="alert">{{ result ? (zh?'保留上次有效选框。':'Previous valid ROI retained. ') : '' }}{{ qa.entry.value.error }}</p>
    <RampGeometryEditor/>
    <QaPrintPreview v-if="printHtml" :html="printHtml" :title="zh?'线斜坡报告预览':'Ramp report preview'" :zh="zh"
      @close="printHtml=''" @error="fileError=zh?'报告预览加载失败。':'Could not load report preview.'"/>
    <template v-if="result && chart">
      <div v-if="qa.entry.value?.historical" class="historical" :data-slice-index="result.sourceSlice.index">
        <span>{{ zh?'历史结果':'Saved result' }} · {{ zh?'层':'Slice' }} {{ result.sourceSlice.index+1 }} · {{ result.algorithmVersion }} · {{ new Date(result.computedAt).toLocaleString(locale) }}</span>
        <button :disabled="busy || !qa.available() || qa.dragging.value" @click="qa.edit(qa.entry.value.id,qa.entry.value.request.pixelCorners)">{{zh?'重新计算':'Recalculate'}}</button>
      </div>
      <dl><dt>{{ zh?'剖面半高宽':'Profile FWHM' }}</dt><dd>{{ formatNumber(result.fwhmMm, 3) }} mm</dd>
        <dt>{{ zh?'换算层厚':'Derived thickness' }} ({{result.angleDegrees}}°)</dt><dd>{{ formatNumber(result.thicknessMm, 3) }} mm</dd>
      </dl>
      <figure><svg viewBox="0 0 240 100" role="img" :aria-label="zh?'去背景剖面':'Background-subtracted profile'">
        <path d="M4,4 V94 H236" fill="none" stroke="var(--theme-border-soft)" />
        <path :d="chart.raw" fill="none" stroke="var(--theme-accent)" stroke-width="1.5"/>
        <path v-if="chart.fit" :d="chart.fit" data-ramp-fit fill="none" stroke="var(--theme-accent-warm)" stroke-dasharray="4 2"/>
      </svg><figcaption>0 – {{ formatNumber(chart.span, 2) }} mm · {{ result.method==='gaussian' ? (zh?'原始 / 拟合':'Measured / fitted') : (zh?'实测剖面':'Measured profile') }}</figcaption></figure>
      <p v-for="w in result.warnings" :key="w">{{ warnings[w][zh?0:1] }}</p>
    </template>
    <p v-else-if="qa.entry.value && !qa.entry.value.error" role="status">{{ zh?'计算中…':'Calculating…' }}</p>
  </section>
</template>
<style scoped>
.ramp-panel { display:grid; align-content:start; gap:9px; color:var(--theme-text-primary); padding:8px 2px; overflow:auto; }
label,.records { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px; }
.records label { flex:1; }
.file-actions,.historical { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.file-actions button {display:inline-flex;gap:4px;align-items:center}
.file-actions input[type=checkbox] {width:auto}
.historical { font-size:12px; color:var(--theme-text-secondary); }
select,input,button { appearance:auto; background:var(--theme-surface-panel-strong-solid); border:1px solid var(--theme-border-soft); border-radius:4px; color:inherit; padding:5px; }
input { width:78px; } button { display:grid; place-items:center; }
dl { margin:0; padding-block:8px; display:grid; grid-template-columns:1fr auto; gap:6px; border-block:1px solid var(--theme-border-soft); font-size:13px; }
dd { margin:0; font-variant-numeric:tabular-nums; font-weight:700; }
figure,p { margin:0; } svg { display:block; width:100%; max-height:130px; }
figcaption,p { font-size:12px; } figcaption { color:var(--theme-text-secondary); } p { color:var(--theme-status-warning-text); }
</style>
