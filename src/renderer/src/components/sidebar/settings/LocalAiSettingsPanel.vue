<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import AppIcon from '../../AppIcon.vue'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { reasonLabel } from '../../../composables/segmentation/localAiPresentation'
import { connectLocalAiDesktop, getLocalAiCapabilities, localAiApi, localAiReason, probeLocalAi, setLocalAiSessionAccess } from '../../../services/localAi'
import { viewerRuntime } from '../../../platform/runtime'
import type { LocalAiCapabilitiesResponse } from '@shared/generated/backendApi'

const { locale } = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const password = ref('')
const busy = ref(false)
const caps = shallowRef<LocalAiCapabilitiesResponse | null>(null)
const reason = ref<string | null>('not_probed')
let disposed = false
const native = !!viewerRuntime.localAi
watch(localAiApi.authority!, () => { caps.value = null; reason.value = 'local_ai_unavailable' })
async function run(action: 'connect' | 'probe' | 'configure'): Promise<void> {
  if (busy.value) return
  busy.value = true; caps.value = null; reason.value = null
  try {
    if (action === 'configure' && viewerRuntime.localAi) {
      setLocalAiSessionAccess(null)
      await viewerRuntime.localAi.configureEnvironment()
      if (disposed) return
      await connectLocalAiDesktop(viewerRuntime.localAi)
    } else if (action === 'connect') {
      if (viewerRuntime.localAi) await connectLocalAiDesktop(viewerRuntime.localAi)
      else setLocalAiSessionAccess(password.value)
    }
    password.value = ''
    if (disposed) return
    const result = await (action === 'connect' ? getLocalAiCapabilities() : probeLocalAi())
    if (disposed) return
    caps.value = result; reason.value = result.model_ready ? null : localAiReason(result.reason)
  } catch (e) { if (!disposed) reason.value = localAiReason(e) }
  finally { password.value = ''; if (!disposed) busy.value = false }
}
onBeforeUnmount(() => { disposed = true; password.value = '' })
</script>

<template>
  <section class="local-ai-settings" data-testid="local-ai-settings" :aria-busy="busy">
    <h3>{{ zh ? '本地 AI 环境' : 'Local AI Environment' }}</h3>
    <form v-if="!native" class="access-row" @submit.prevent="run('connect')">
      <label for="local-ai-access">{{ zh ? '会话访问凭证' : 'Session access' }}</label>
      <input id="local-ai-access" v-model="password" type="password" autocomplete="off" spellcheck="false" :disabled="busy" />
      <button type="submit" data-testid="ai-connect" :disabled="busy || !password"><AppIcon name="sync" :size="16" />{{ zh ? '连接' : 'Connect' }}</button>
    </form>
    <div class="actions">
      <button v-if="native" type="button" data-testid="ai-connect" :disabled="busy" @click="run('connect')"><AppIcon name="sync" :size="16" />{{ zh ? '连接' : 'Connect' }}</button>
      <button v-if="native" type="button" data-testid="ai-configure" :disabled="busy" @click="run('configure')"><AppIcon name="settings" :size="16" />{{ zh ? '选择本地环境' : 'Choose Local Environment' }}</button>
      <button type="button" data-testid="ai-probe" :disabled="busy" @click="run('probe')"><AppIcon name="sync" :size="16" />{{ zh ? '检查环境' : 'Check Environment' }}</button>
    </div>
    <p role="status">{{ busy ? (zh ? '检查中…' : 'Checking...') : reason ? reasonLabel(reason, zh) : (zh ? '环境就绪' : 'Environment ready') }}</p>
    <dl v-if="caps">
      <dt>{{ zh ? '引擎' : 'Engine' }}</dt><dd>{{ caps.engine_version ?? '-' }}</dd>
      <dt>{{ zh ? '设备' : 'Devices' }}</dt><dd>{{ caps.devices.join(', ') || '-' }}</dd>
      <dt>{{ zh ? '可用器官' : 'Available organs' }}</dt><dd>{{ caps.organs.length }}</dd>
    </dl>
  </section>
</template>

<style scoped>
.local-ai-settings { color: var(--theme-text-primary); display: grid; gap: 16px; min-width: 0; letter-spacing: 0; }
h3 { font-size: 16px; font-weight: 600; }
.access-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
label { grid-column: 1 / -1; font-size: 13px; }
input { min-width: 0; width: 100%; }
input, button { border: 1px solid var(--theme-border-soft); border-radius: 6px; padding: 8px 12px; background: var(--theme-surface-card); color: var(--theme-text-primary); }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 13px; white-space: normal; }
button:disabled { opacity: .5; cursor: not-allowed; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
p { font-size: 13px; color: var(--theme-text-secondary); overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px 16px; font-size: 13px; }
dd { overflow-wrap: anywhere; }
</style>
