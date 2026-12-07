<script setup lang="ts">
import {ref, watch} from 'vue'

const props=defineProps<{label:string;value:number;min:number;max:number}>()
const emit=defineEmits<{commit:[value:number]}>()
const draft=ref(String(props.value))
watch(()=>props.value,value=>{draft.value=String(value)})

function commit(event:Event) {
  const input=event.target as HTMLInputElement
  if(!input.validity.valid || !Number.isFinite(input.valueAsNumber)) {
    draft.value=String(props.value)
    return
  }
  if(input.valueAsNumber!==props.value) emit('commit',input.valueAsNumber)
}
</script>
<template>
  <label>{{label}} <input type="number" step="any" :min="min" :max="max" :value="draft"
    @input="draft=($event.target as HTMLInputElement).value" @change="commit"></label>
</template>
<style scoped>
input {width:4.5rem;border:1px solid currentColor;border-radius:4px;padding:.15rem .4rem}
</style>
