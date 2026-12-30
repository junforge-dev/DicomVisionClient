<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { BACKEND_RESTART } from '../../../composables/workspace/core/backendRestart'
import { getWorkspaceId } from '../../../services/workspaceIdentity'
import AppIcon from '../../AppIcon.vue'
import ManagedInstallStatus from './ManagedInstallStatus.vue'
import { parseInstallProgress, type ManagedInstallProgress, type ManagedTool } from '@shared/localAi'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { ctAiEnabled, setCtAiEnabled } from '../../../composables/ui/ctAiPreference'
import { reasonLabel } from '../../../composables/segmentation/localAiPresentation'
import { connectLocalAiDesktop, getLocalAiCapabilities, localAiApi, localAiReason, probeLocalAi, probeNodules, probeRadiomics, setLocalAiSessionAccess } from '../../../services/localAi'
import { viewerRuntime } from '../../../platform/runtime'
import type { LocalAiCapabilitiesResponse, NoduleRuntimeResponse, RadiomicsRuntimeResponse } from '@shared/generated/backendApi'

const { locale } = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const password = ref('')
const connectionError = ref<string | null>(null)
type TotalAction = 'connect' | 'probe' | 'configure' | 'install'
const totalAction = ref<TotalAction | null>(null)
const busy = computed(() => totalAction.value !== null)
const caps = shallowRef<LocalAiCapabilitiesResponse | null>(null)
const radio = shallowRef<RadiomicsRuntimeResponse | null>(null)
const radioBusy = ref(false), radioReason = ref<string | null>(null)
const installing = ref(false), installingTotal = ref(false)
const detector = shallowRef<NoduleRuntimeResponse | null>(null)
const detectorReason = ref<string | null>(null)
const detectorPhase = ref<'idle' | 'install' | 'connect' | 'probe'>('idle')
const panelBusy = computed(() => busy.value || radioBusy.value || detectorPhase.value !== 'idle')
const reason = ref<string | null>('not_probed')
let disposed = false
let aiGeneration = 0
const progress = shallowRef<{ tool:ManagedTool; event:ManagedInstallProgress } | null>(null)
const cancelling = ref<ManagedTool | null>(null)
let nativeOperation: { tool:ManagedTool; retired:boolean; scope?:string; workspace:string } | null = null
async function runNative(tool: ManagedTool, operation: (emit:(p:ManagedInstallProgress)=>void) => Promise<boolean>,
  onCancelled?: () => void): Promise<boolean> {
  const owner = { tool, retired:false, scope:localAiApi.scope?.(), workspace:getWorkspaceId() }
  const authority = localAiApi.authority!.value
  nativeOperation = owner
  progress.value = null; cancelling.value = null
  try {
    const ok = await operation(event => {
      if (disposed || nativeOperation !== owner || owner.retired || authority !== localAiApi.authority!.value) return
      const safe = parseInstallProgress(event)
      if (safe) progress.value = { tool, event:safe }
    })
    // Only a native false is a confirmed cancellation, not an ignored late completion.
    if (ok === false && !disposed && nativeOperation === owner && authority === localAiApi.authority!.value) onCancelled?.()
    return ok && !owner.retired && !disposed && nativeOperation === owner
  } catch (error) {
    if (!owner.retired && !disposed && nativeOperation === owner) throw error
    return false
  } finally {
    if (nativeOperation === owner) { nativeOperation = null; progress.value = null; cancelling.value = null }
  }
}
const legacyInstall = { totalseg:'installTotalSeg', radiomics:'installRadiomics', nodules:'installNodules' } as const
function canInstall(tool:ManagedTool) {
  const bridge = viewerRuntime.localAi
  return !!(bridge?.installWithProgress || bridge?.[legacyInstall[tool]])
}
function installManaged(tool:ManagedTool) {
  const bridge = viewerRuntime.localAi!
  const generation = aiGeneration
  return runNative(tool, emit => bridge.installWithProgress ? bridge.installWithProgress(tool,emit) : bridge[legacyInstall[tool]]!(), () => {
    if (tool !== 'radiomics' && !currentAi(generation)) return
    const status = tool === 'radiomics' ? radioReason : tool === 'nodules' ? detectorReason : reason
    status.value = 'setup-cancelled'
  })
}
function setupStatus(code: string) {
  return code === 'setup-cancelled' ? (zh.value ? '已取消设置。' : 'Setup cancelled.') : reasonLabel(code, zh.value)
}
const currentAi = (generation: number) => !disposed && ctAiEnabled.value && generation === aiGeneration
watch(ctAiEnabled, enabled => {
  if (enabled) return
  aiGeneration++
  if (nativeOperation && nativeOperation.tool !== 'radiomics' && !nativeOperation.retired) void cancelInstall(nativeOperation.tool)
  installingTotal.value = false
  if (totalAction.value !== 'connect') totalAction.value = null
  detectorPhase.value = 'idle'
  caps.value = null; reason.value = 'not_probed'
  detector.value = null; detectorReason.value = null
}, { flush: 'sync' })
const native = !!viewerRuntime.localAi
const restartBlocked = inject(BACKEND_RESTART, null)?.blocked ?? computed(() => false)
function toggleCtAi(event: Event) {
  const input = event.target as HTMLInputElement
  setCtAiEnabled(input.checked)
  input.checked = ctAiEnabled.value
}
watch(localAiApi.authority!, () => {
  // An approved native restart changes the backend origin before its installer returns.
  // Drop old progress in either case; only that trusted completion may reconnect.
  progress.value = null
  if (nativeOperation && !nativeOperation.retired &&
      (nativeOperation.scope === localAiApi.scope?.() || nativeOperation.workspace !== getWorkspaceId())) {
    void cancelInstall(nativeOperation.tool)
  }
  connectionError.value = null
  caps.value = null; reason.value = 'local_ai_unavailable'; radio.value = null; radioReason.value = null
  detector.value = null; detectorReason.value = null
}, { flush: 'sync' })
async function checkRadio(configure: boolean | 'install') {
  if (panelBusy.value || (configure && restartBlocked.value)) return
  radioBusy.value = true
  try {
    if (configure) {
      const bridge = viewerRuntime.localAi
      if (!bridge) return
      installing.value = configure === 'install'
      const changed = installing.value ? await installManaged('radiomics') :
        await runNative('radiomics', async () => (await bridge.configureRadiomics?.()) === true)
      installing.value = false
      if (!changed || disposed) return
      await connectLocalAiDesktop(bridge, { preserveIfUnchanged: true })
    }
    if (disposed) return
    radio.value = null; radioReason.value = null
    const result = await probeRadiomics()
    if (!disposed) {
      radio.value = result
      if (!caps.value && reason.value === 'local_ai_unavailable') reason.value = 'not_probed'
    }
  } catch (e) {
    if (!disposed) { radio.value = null; radioReason.value = installing.value ? 'radiomics-install-failed' : localAiReason(e) }
  } finally { installing.value = false; if (!disposed) radioBusy.value = false }
}
async function checkDetector(install: boolean) {
  if (panelBusy.value || !ctAiEnabled.value || (install && restartBlocked.value)) return
  const generation = aiGeneration
  detector.value = null; detectorReason.value = null
  let session = localAiApi.authority!.value
  try {
    if (install) {
      const bridge = viewerRuntime.localAi
      if (!bridge || !canInstall('nodules')) return
      detectorPhase.value = 'install'
      if (!await installManaged('nodules') || !currentAi(generation)) return
      detectorPhase.value = 'connect'
      await connectLocalAiDesktop(bridge, { preserveIfUnchanged: true })
      session = localAiApi.authority!.value
      if (!currentAi(generation)) return
      reason.value = 'not_probed'
    }
    detectorPhase.value = 'probe'
    const report = await probeNodules()
    if (currentAi(generation) && session === localAiApi.authority!.value) {
      detector.value = report; detectorReason.value = null
    }
  } catch (e) {
    if (currentAi(generation) && (detectorPhase.value !== 'probe' || session === localAiApi.authority!.value)) {
      detectorReason.value = detectorPhase.value === 'install' ? 'nodules-install-failed' : localAiReason(e)
    }
  } finally { if (currentAi(generation)) detectorPhase.value = 'idle' }
}
async function cancelInstall(tool: ManagedTool) {
  const owner = nativeOperation
  if (!owner || owner.tool !== tool || cancelling.value === tool) return
  owner.retired = true; progress.value = null; cancelling.value = tool
  try {
    const bridge = viewerRuntime.localAi
    if (tool !== 'radiomics' || bridge?.installWithProgress) await bridge?.cancelManagedInstall?.(tool)
    else await bridge?.cancelManagedInstall?.()
  } catch {
    if (disposed || nativeOperation !== owner) return
    cancelling.value = null
    if (tool === 'nodules') detectorReason.value = 'local_ai_unavailable'
    else if (tool === 'totalseg') reason.value = 'local_ai_unavailable'
    else radioReason.value = 'local_ai_unavailable'
  }
}
async function run(action: TotalAction): Promise<void> {
  if ((action === 'install' || action === 'configure') && restartBlocked.value) return
  if (panelBusy.value || (action !== 'connect' && !ctAiEnabled.value)) return
  const generation = aiGeneration
  totalAction.value = action
  try {
    if (action === 'install') {
      const bridge = viewerRuntime.localAi
      if (!bridge || !canInstall('totalseg')) return
      installingTotal.value = true
      const installed = await installManaged('totalseg')
      if (!currentAi(generation)) return
      installingTotal.value = false
      if (!installed) return
      await connectLocalAiDesktop(bridge, { preserveIfUnchanged: true })
    } else if (action === 'configure' && viewerRuntime.localAi) {
      const bridge = viewerRuntime.localAi
      // The current host returns false on cancellation. Legacy bridges used
      // a void result, so only an explicit rejection ends the operation here.
      if (!await runNative('totalseg', async () => (await bridge.configureEnvironment()) !== false)) return
      if (!currentAi(generation)) return
      await connectLocalAiDesktop(viewerRuntime.localAi, { preserveIfUnchanged: true })
    } else if (action === 'connect') {
      connectionError.value = null
      if (viewerRuntime.localAi) await connectLocalAiDesktop(viewerRuntime.localAi)
      else setLocalAiSessionAccess(password.value)
      password.value = ''
    }
    if (!currentAi(generation)) return
    const result = await (action === 'connect' ? getLocalAiCapabilities() : probeLocalAi())
    if (!currentAi(generation)) return
    caps.value = result; reason.value = result.model_ready ? null : localAiReason(result.reason)
  } catch (e) {
    if (!disposed && action === 'connect') connectionError.value = localAiReason(e)
    if (currentAi(generation)) { caps.value = null; reason.value = installingTotal.value ? 'totalseg-install-failed' : localAiReason(e) }
  }
  finally {
    if (!disposed && (action === 'connect' || generation === aiGeneration)) {
      totalAction.value = null; installingTotal.value = false
      if (action === 'connect') password.value = ''
    }
  }
}
onBeforeUnmount(() => {
  disposed = true
  if (nativeOperation && !nativeOperation.retired) void cancelInstall(nativeOperation.tool)
  password.value = ''
})
</script>

<template>
  <section class="local-ai-settings" data-testid="local-ai-settings" :aria-busy="panelBusy">
    <h3>{{ zh ? '本地 AI 环境' : 'Local AI Environment' }}</h3>
    <p v-if="native && restartBlocked" role="status" data-testid="restart-blocked">{{
      zh ? '更换环境会重启本地服务。请先保存或取消编辑，等待当前任务完成或将其停止。'
        : 'Changing environments restarts the local service. Save or cancel edits and finish or stop active tasks first.'
    }}</p>
    <label class="ct-ai-toggle"><input data-testid="ct-ai-enabled" type="checkbox" :checked="ctAiEnabled"
      @change="toggleCtAi" />{{ zh ? '启用 CT AI' : 'Enable CT AI' }}</label>
    <form v-if="!native" class="access-row" @submit.prevent="run('connect')">
      <label for="local-ai-access">{{ zh ? '会话访问凭证' : 'Session access' }}</label>
      <input id="local-ai-access" v-model="password" type="password" autocomplete="off" spellcheck="false" :disabled="busy" />
      <button type="submit" data-testid="ai-connect" :disabled="panelBusy || !password"><AppIcon name="sync" :size="16" />{{ zh ? '连接' : 'Connect' }}</button>
    </form>
    <p v-if="!ctAiEnabled && connectionError" role="status">{{ reasonLabel(connectionError, zh) }}</p>
    <h4>TotalSegmentator</h4>
    <div class="actions">
      <button v-if="native" type="button" data-testid="ai-connect" :disabled="panelBusy" @click="run('connect')"><AppIcon name="sync" :size="16" />{{ zh ? '连接' : 'Connect' }}</button>
      <button v-if="canInstall('totalseg') && !installingTotal" type="button" data-testid="totalseg-install" :disabled="!ctAiEnabled || panelBusy || restartBlocked" @click="run('install')"><AppIcon name="settings" :size="16" />{{ zh ? '安装或修复' : 'Install or repair' }}</button>
      <button v-if="installingTotal && viewerRuntime.localAi?.cancelManagedInstall" type="button" data-testid="totalseg-cancel" :disabled="cancelling === 'totalseg'" @click="cancelInstall('totalseg')"><AppIcon name="close" :size="16" />{{ zh ? '取消安装' : 'Cancel installation' }}</button>
      <button v-if="native" type="button" data-testid="ai-configure" :disabled="!ctAiEnabled || panelBusy || restartBlocked" @click="run('configure')"><AppIcon name="settings" :size="16" />{{ zh ? '选择分割环境' : 'Choose segmentation environment' }}</button>
      <button type="button" data-testid="ai-probe" :disabled="!ctAiEnabled || panelBusy" @click="run('probe')"><AppIcon name="sync" :size="16" />{{ zh ? '检查分割环境' : 'Check segmentation environment' }}</button>
    </div>
    <ManagedInstallStatus v-if="progress?.tool === 'totalseg'" data-testid="totalseg-progress" :event="progress.event" :zh="zh" />
    <p v-else role="status">{{ !ctAiEnabled ? (zh ? 'CT AI 已关闭' : 'CT AI is off') : installingTotal && cancelling === 'totalseg' ? (zh ? '正在取消安装…' : 'Cancelling installation...') : installingTotal ? (zh ? '正在准备分割环境和模型…' : 'Preparing segmentation environment and model...') : busy ? (zh ? '检查中…' : 'Checking...') : reason === 'not_probed' ? (zh ? '尚未检查' : 'Not checked') :
      reason ? setupStatus(reason) : (zh ? '分割环境就绪' : 'Segmentation environment ready') }}</p>
    <dl v-if="caps && (caps.engine_version || caps.devices.length || caps.organs.length)">
      <dt>{{ zh ? '引擎' : 'Engine' }}</dt><dd>{{ caps.engine_version ?? '-' }}</dd>
      <dt>{{ zh ? '设备' : 'Devices' }}</dt><dd>{{ caps.devices.join(', ') || '-' }}</dd>
      <dt>{{ zh ? '可用器官' : 'Available organs' }}</dt><dd>{{ caps.organs.length }}</dd>
    </dl>
    <h4>PyRadiomics</h4>
    <div class="actions">
      <button v-if="canInstall('radiomics') && !installing" type="button" data-testid="radiomics-install" :disabled="panelBusy || restartBlocked" @click="checkRadio('install')">
        <AppIcon name="settings" :size="16" />{{ zh ? '安装或修复' : 'Install or repair' }}
      </button>
      <button v-if="installing && viewerRuntime.localAi?.cancelManagedInstall" type="button" data-testid="radiomics-cancel" :disabled="cancelling === 'radiomics'" @click="cancelInstall('radiomics')">
        <AppIcon name="close" :size="16" />{{ zh ? '取消安装' : 'Cancel installation' }}
      </button>
      <button v-if="viewerRuntime.localAi?.configureRadiomics" type="button" data-testid="radiomics-configure" :disabled="panelBusy || restartBlocked" @click="checkRadio(true)">
        <AppIcon name="settings" :size="16" />{{ zh ? '选择解释器' : 'Choose interpreter' }}
      </button>
      <button type="button" data-testid="radiomics-probe" :disabled="panelBusy" @click="checkRadio(false)">
        <AppIcon name="sync" :size="16" />{{ zh ? '运行体模检查' : 'Run phantom check' }}
      </button>
    </div>
    <ManagedInstallStatus v-if="progress?.tool === 'radiomics'" data-testid="radiomics-progress" :event="progress.event" :zh="zh" />
    <p v-else role="status" data-testid="radiomics-status">{{ cancelling === 'radiomics' ? (zh ? '正在取消安装…' : 'Cancelling installation...') : installing ? (zh ? '正在准备托管环境…' : 'Preparing managed environment...') : radioBusy ? (zh ? '检查中…' : 'Checking...') : radioReason ? setupStatus(radioReason) :
      radio ? `${zh ? '体模检查通过' : 'Phantom check passed'} · PyRadiomics ${radio.versions.PyRadiomics} · ${radio.preset}` : (zh ? '尚未检查' : 'Not checked') }}</p>
    <h4>{{ zh ? 'MONAI 肺结节检测器' : 'MONAI lung nodule detector' }}</h4>
    <div class="actions">
      <button v-if="canInstall('nodules') && detectorPhase !== 'install'" type="button" data-testid="nodules-install"
        :disabled="!ctAiEnabled || panelBusy || restartBlocked" @click="checkDetector(true)">
        <AppIcon name="settings" :size="16" />{{ zh ? '安装或修复' : 'Install or repair' }}
      </button>
      <button v-if="detectorPhase === 'install' && viewerRuntime.localAi?.cancelManagedInstall" type="button" data-testid="nodules-cancel"
        :disabled="cancelling === 'nodules'" @click="cancelInstall('nodules')">
        <AppIcon name="close" :size="16" />{{ zh ? '取消安装' : 'Cancel installation' }}
      </button>
      <button type="button" data-testid="nodules-probe" :disabled="!ctAiEnabled || panelBusy" @click="checkDetector(false)">
        <AppIcon name="sync" :size="16" />{{ zh ? '检查检测器' : 'Check detector' }}
      </button>
    </div>
    <ManagedInstallStatus v-if="progress?.tool === 'nodules'" data-testid="nodules-progress" :event="progress.event" :zh="zh" />
    <p v-else role="status" data-testid="nodules-status">
      <template v-if="!ctAiEnabled">{{ zh ? 'CT AI 已关闭' : 'CT AI is off' }}</template>
      <template v-else-if="detectorPhase === 'install' && cancelling === 'nodules'">{{ zh ? '正在取消安装…' : 'Cancelling installation...' }}</template>
      <template v-else-if="detectorPhase === 'install'">{{ zh ? '正在安装检测器和模型…' : 'Installing detector and model...' }}</template>
      <template v-else-if="detectorPhase !== 'idle'">{{ zh ? '检查中…' : 'Checking...' }}</template>
      <template v-else-if="detectorReason">{{ setupStatus(detectorReason) }}</template>
      <template v-else-if="detector">{{ zh ? '体模检查通过' : 'Phantom check passed' }} ·
        {{ zh ? '模型包' : 'Bundle' }} {{ detector.bundle_version }} · MONAI {{ detector.monai_version }} ·
        PyTorch {{ detector.torch_version }} · {{ detector.devices.join(', ') }}</template>
      <template v-else>{{ zh ? '尚未检查' : 'Not checked' }}</template>
    </p>
  </section>
</template>

<style scoped>
.local-ai-settings { color: var(--theme-text-primary); display: grid; gap: 16px; min-width: 0; letter-spacing: 0; }
h3 { font-size: 16px; font-weight: 600; }
.access-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
label { grid-column: 1 / -1; font-size: 13px; }
.ct-ai-toggle { display: flex; align-items: center; gap: 8px; }
.ct-ai-toggle input { accent-color: var(--theme-accent); }
input[type=password] { min-width: 0; width: 100%; }
input[type=password], button { border: 1px solid var(--theme-border-soft); border-radius: 6px; padding: 8px 12px; background: var(--theme-surface-card); color: var(--theme-text-primary); }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 13px; white-space: normal; }
button:disabled { opacity: .5; cursor: not-allowed; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
p { font-size: 13px; color: var(--theme-text-secondary); overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 16px; font-size: 13px; }
dd { overflow-wrap: anywhere; }
</style>
