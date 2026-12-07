<script setup lang="ts">
import { useQaNumberFormat } from '../../../composables/qa/useQaNumberFormat'
import {computed} from 'vue'
import type { ViewerMtfItem } from '../../../types/viewer'
import { useUiPreferences } from '../../../composables/ui/useUiPreferences'
import { maximumChange, sensitivityFrequency } from '../../../composables/qa/mtfSensitivity'

const formatNumber = useQaNumberFormat()

const props=defineProps<{item:ViewerMtfItem; zh:boolean; equivalent:boolean; unit:string}>()
defineEmits<{run:[]}>()
const {mtfSensitivityPercent,setMtfSensitivityPercent}=useUiPreferences()
const rows=computed(()=>props.item.metrics?.sensitivity ?? [])
const axes=['w','h'] as const, metrics=['mtf50','mtf10'] as const
const names=computed(()=>({
  baseline110:props.zh?'正式窗 110%':'Baseline 110%',window90:'90%',window100:'100%',
  background55:props.zh?'背景 5.5 ×':'Background 5.5 ×'
}))
const tables=computed(()=>axes.map(axis=>({
  axis,
  samples:rows.value.map(row=>({
    name:names.value[row.variant],
    cells:metrics.map(metric=>{
      const sample=row[axis]
      if(sample.error) return props.zh?'计算失败':'Failed'
      const value=sensitivityFrequency(sample,metric,props.equivalent)
      if(value===null) return props.zh?'无交点':'Not reached'
      const scale=props.unit==='lp/cm' && props.item.metrics?.unit==='lp/mm'?10:1
      return formatNumber(value*scale, 3)
    })
  })),
  changes:metrics.map(metric=>maximumChange(rows.value,axis,metric,props.equivalent))
})))
function threshold(event:Event) {
  const input=event.target as HTMLInputElement
  setMtfSensitivityPercent(input.valueAsNumber)
  input.value=String(mtfSensitivityPercent.value)
}
</script>
<template>
  <section class="mtf-sensitivity" :aria-label="zh?'参数敏感性':'Parameter sensitivity'">
    <button v-if="!rows.length" type="button" :disabled="item.stabilityStatus==='pending'" @click="$emit('run')">
      {{ item.stabilityStatus==='pending' ? (zh?'比较中…':'Comparing…') : (zh?'比较处理参数':'Compare processing parameters') }}
    </button>
    <p v-if="item.stabilityStatus==='failed'" role="status">{{zh?'比较未完成，正式读数未更改。':'Comparison unavailable. Baseline unchanged.'}}</p>
    <template v-if="rows.length">
      <label>{{zh?'变化提示阈值 (%)':'Change threshold (%)'}}
        <input type="number" min="1" max="100" step="1" :value="mtfSensitivityPercent" @change="threshold">
      </label>
      <table v-for="table in tables" :key="table.axis">
        <caption>{{table.axis.toUpperCase()}} · {{unit}}</caption>
        <thead><tr><th>{{zh?'方案':'Variant'}}</th><th>{{equivalent?(zh?'等效 MTF50':'Model MTF50'):'MTF50'}}</th><th>MTF10</th></tr></thead>
        <tbody><tr v-for="row in table.samples" :key="row.name">
          <th scope="row">{{row.name}}</th>
          <td v-for="(value,i) in row.cells" :key="metrics[i]">{{value}}</td>
        </tr></tbody>
        <tfoot><tr><th>{{zh?'最大变化':'Max change'}}</th>
          <td v-for="(change,i) in table.changes" :key="metrics[i]">{{change===null?'—':formatNumber(change, 1)+'%'}}
            <strong v-if="change!==null && change>mtfSensitivityPercent">{{zh?'超阈值':'Above threshold'}}</strong>
          </td></tr></tfoot>
      </table>
    </template>
  </section>
</template>
<style scoped>
.mtf-sensitivity { display:grid; gap:8px; font-size:12px; min-width:0 }
button,input { color:inherit; background:var(--theme-surface-panel-strong-solid); border:1px solid var(--theme-border-soft); padding:5px }
button { justify-self:start; cursor:pointer }
input { width:4.5em }
label { display:flex; justify-content:space-between; align-items:center }
table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums }
caption,th { text-align:start }
caption { font-weight:600 }
td,th { padding:3px; border-bottom:1px solid var(--theme-border-soft) }
td { text-align:end }
strong { display:block }
</style>
