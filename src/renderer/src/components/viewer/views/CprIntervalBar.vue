<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '../../AppIcon.vue'
import { markEndpoint, type CprInterval, type Endpoint } from '../../../rendering/slice/cprInterval'

const props = defineProps<{ zh:boolean; interval?:CprInterval; position?:number; length?:number; disabled:boolean }>()
const emit = defineEmits<{ change:[interval:CprInterval | undefined] }>()
const endpoints = ['start','end'] as const
const ready = computed(()=>!props.disabled && props.length!==undefined && props.position!==undefined)
function set(end:Endpoint, mm:number) {
  if (!ready.value || props.length===undefined) return
  emit('change',markEndpoint(props.interval,end,mm,props.length))
}
function numberChanged(end:Endpoint, event:Event) {
  const el=event.target as HTMLInputElement
  if(el.value!=='' && el.checkValidity()) set(end,el.valueAsNumber)
  else el.value=String(props.interval?.[end==='start'?0:1] ?? 0)
}
</script>
<template>
  <details class="cpr-range">
    <summary>{{ zh?'路径区间':'Path interval' }} <output data-testid="cpr-interval-length">{{ interval ? (interval[1]-interval[0]).toFixed(2)+' mm' : '—' }}</output></summary>
    <fieldset :disabled="!ready">
      <label v-for="(end,i) in endpoints" :key="end">
        {{ i===0?'A':'B' }} (mm)
        <input type="number" step="any" min="0" :max="length" :value="interval?.[i] ?? 0"
          :aria-label="i===0?(zh?'区间起点':'Interval start'):(zh?'区间终点':'Interval end')" @change="numberChanged(end,$event)">
        <button type="button" @click="set(end,position!)">{{ i===0?(zh?'标 A':'Mark A'):(zh?'标 B':'Mark B') }}</button>
      </label>
      <button type="button" :disabled="!interval" :title="zh?'清除区间':'Clear interval'" @click="emit('change',undefined)"><AppIcon name="trash" :size="14"/></button>
    </fieldset>
  </details>
</template>
<style scoped>
.cpr-range{padding:.2rem .55rem;font-size:.85rem}
summary{cursor:pointer}output{margin-inline-start:.6rem;font-variant-numeric:tabular-nums}
fieldset,label{display:flex;flex-wrap:wrap;align-items:center;gap:.4rem}
fieldset{gap:.8rem;margin-top:.25rem}input,button{border:1px solid currentColor;border-radius:4px;padding:.12rem .35rem}
input{width:5.5rem;color:inherit}button:disabled,fieldset:disabled{opacity:.55}
</style>
