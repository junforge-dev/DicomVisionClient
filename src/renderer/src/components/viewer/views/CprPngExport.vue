<script setup lang="ts">
import {nextTick,onBeforeUnmount,ref,watch} from 'vue'
import type { CprExportCheck } from '@shared/generated/backendApi'
import AppIcon from '../../AppIcon.vue'
import {api} from '../../../services/api'
import {saveExportedFile} from '../../../platform/exporting'
import {useUiPreferences} from '../../../composables/ui/useUiPreferences'
import {captureCprPng,layoutIdentity,type CprPngScope} from '../../../rendering/slice/cprPng'

const props=defineProps<{root?:HTMLElement;viewId?:string;version?:string;revision:string;ready:boolean;zh:boolean;focus?:'strip'|'section'}>()
const scope=ref<CprPngScope>('strip'), exporting=ref(false),message=ref('')
const {exportPreference}=useUiPreferences()
let generation=0
watch(()=>props.focus,f=>{if(f && scope.value!=='combined' && scope.value!==f) scope.value=f},{immediate:true})
watch([scope,()=>props.revision,()=>props.ready],()=>{generation++;message.value=''},{flush:'sync'})
onBeforeUnmount(()=>generation++)
async function save(){
  if(!props.ready || exporting.value || !props.root || !props.viewId || !props.version) return
  const original=generation,root=props.root,kind=scope.value,version=props.version
  const current=()=>original===generation && props.ready && root.isConnected
  exporting.value=true;message.value=''
  try {
    await nextTick()
    if(!current()) return
    const bounds=layoutIdentity(root,kind)
    const {data}=await api.post<CprExportCheck>('/view/cpr/export-check',{viewId:props.viewId,dataVersion:version},{timeout:120000})
    if(!current()) return
    if(data.dataVersion!==version || !['noDeclaredRisk','unmarked','declaredRisk'].includes(data.pixelRisk)) throw new Error('Source mismatch')
    if(data.pixelRisk==='declaredRisk'){
      message.value=props.zh?'源影像头信息提示身份风险，未导出。':'Source headers indicate an identity risk. No file was exported.'
      return
    }
    if(data.pixelRisk==='unmarked' && !window.confirm(props.zh?
      '部分源影像未声明无烧录标注，像素中可能包含身份信息。仍导出当前 PNG？':
      'Some source images do not rule out burned-in identifying text. Export these pixels to PNG?')) return
    const unchanged=()=>current() && bounds===layoutIdentity(root,kind)
    if(!unchanged()) return
    const bytes=await captureCprPng(root,kind,props.zh)
    if(!unchanged()) return
    await saveExportedFile({data:bytes,fileName:'cpr-'+kind+'.png',mimeType:'image/png',exportPreference:exportPreference.value})
  } catch {
    if(current()) message.value=props.zh?'无法核对源影像或生成 PNG，未完成导出。':'Could not verify the source or finish the PNG export.'
  } finally {exporting.value=false}
}
</script>
<template>
  <select v-model="scope" :aria-label="zh?'PNG 导出范围':'PNG export scope'">
    <option value="strip" :disabled="focus==='section'">{{zh?'展开图':'Straightened'}}</option>
    <option value="section" :disabled="focus==='strip'">{{zh?'横断面':'Cross-section'}}</option>
    <option value="combined">{{zh?'组合视图':'Combined views'}}</option>
  </select>
  <button type="button" :title="zh?'导出 CPR PNG':'Export CPR PNG'" :disabled="!ready || exporting" @click="save"><AppIcon name="export" :size="16"/></button>
  <span v-if="message" role="alert">{{message}}</span>
</template>
