<script setup lang="ts">
import { computed, ref, toRef, watch } from 'vue'
import AppIcon from '../../AppIcon.vue'
import { useUiLocale } from '../../../composables/ui/useUiLocale'
import { useLocalAi, type LocalAiTarget } from '../../../composables/segmentation/useLocalAi'
import { organLabel, reasonLabel, stageLabel } from '../../../composables/segmentation/localAiPresentation'
import type { LocalAiApi } from '../../../services/localAi'
import LocalAiSettingsPanel from '../../sidebar/settings/LocalAiSettingsPanel.vue'

const props = defineProps<{ isOpen: boolean; target: LocalAiTarget | null; api?: LocalAiApi }>()
const emit = defineEmits<{ close: []; applied: [] }>()
const { locale } = useUiLocale()
const zh = computed(() => locale.value === 'zh-CN')
const ai = useLocalAi({ target: toRef(props, 'target'), api: props.api })
const { capabilities, job, selectedOrgans, device, reason, preparationError, preparing, working, cancelPending, startUncertain, canRecoverStart, canStart, canApply } = ai
const search = ref('')
const settingsOpen = ref(false)
const organs = computed(() => (capabilities.value?.organs ?? ['liver', 'spleen', 'kidney_left', 'kidney_right'])
  .filter(o => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(o))
  .filter(o => `${o} ${organLabel(o)}`.toLowerCase().includes(search.value.trim().toLowerCase())))
const terminal = computed(() => !!job.value && ['applied', 'cancelled', 'discarded', 'failed'].includes(job.value.state))
const status = computed(() => {
  if (job.value?.state === 'applied') return stageLabel('applied', zh.value)
  if (job.value?.state === 'ready' && !canApply.value && !working.value && !preparing.value && reason.value === 'pending-result') return reasonLabel('target-mismatch', zh.value)
  return reason.value ? reasonLabel(reason.value, zh.value) : (zh.value ? '已准备' : 'Prepared')
})
async function apply(): Promise<void> { if (await ai.applyReady()) emit('applied') }
watch(() => props.isOpen, (open) => { if (open) void ai.refresh() }, { immediate: true })
</script>

<template>
  <Teleport to="body">
    <div v-show="isOpen" class="ai-backdrop" @keydown.esc="emit('close')">
      <section role="dialog" aria-modal="true" :aria-label="zh ? '自动分割' : 'Automatic Segmentation'" class="ai-dialog">
        <header>
          <h2><AppIcon name="segmentation" :size="20" />{{ zh ? '自动分割' : 'Automatic Segmentation' }}</h2>
          <div class="ai-header-actions">
            <button type="button" :title="zh ? 'AI 环境' : 'AI Environment'" :aria-label="zh ? 'AI 环境' : 'AI Environment'" @click="settingsOpen = !settingsOpen"><AppIcon name="settings" :size="18" /></button>
            <button type="button" :title="zh ? '关闭' : 'Close'" :aria-label="zh ? '关闭' : 'Close'" @click="emit('close')"><AppIcon name="close" :size="18" /></button>
          </div>
        </header>
        <div class="ai-body">
          <LocalAiSettingsPanel v-if="settingsOpen" />
          <div class="ai-selection-toolbar">
            <input v-model="search" data-testid="ai-organ-search" type="search" :aria-label="zh ? '搜索器官' : 'Search organs'" :placeholder="zh ? '搜索器官' : 'Search organs'" />
            <label>{{ zh ? '设备' : 'Device' }}
              <select v-model="device" :disabled="working || (!!job && !terminal)">
                <option value="auto">{{ zh ? '自动' : 'Auto' }}</option>
                <option v-for="d in capabilities?.devices ?? []" :key="d" :value="d">{{ d }}</option>
              </select>
            </label>
          </div>
          <div class="ai-organ-list">
            <label v-for="organ in organs" :key="organ">
              <input v-model="selectedOrgans" type="checkbox" :value="organ" :disabled="working || (!!job && !terminal)" />
              <span>{{ organLabel(organ) }}</span>
            </label>
          </div>
          <div class="ai-count">{{ zh ? '已选择' : 'Selected' }}: {{ selectedOrgans.length }}</div>
          <section v-if="job" class="ai-result" aria-live="polite">
            <strong>{{ zh ? '自动分割结果' : 'Automatic Result' }}</strong>
            <p>{{ cancelPending ? reasonLabel('cancel-pending', zh) : stageLabel(job.stage, zh) }}</p>
            <p v-if="job.result_summary">{{ job.result_summary.organs.map(organLabel).join(', ') }}</p>
            <p v-if="job.result_summary?.empty_organs.length">{{ zh ? '空结果' : 'Empty results' }}: {{ job.result_summary.empty_organs.map(organLabel).join(', ') }}</p>
            <p v-if="job.expires_at && job.state === 'ready'">{{ zh ? '过期时间' : 'Expires' }}: {{ new Date(job.expires_at * 1000).toLocaleString(locale) }}</p>
          </section>
          <p role="status">{{ status }}</p>
          <p v-if="job?.state === 'applied' && preparationError" data-testid="ai-preparation-error">{{ zh ? '下一任务准备失败：' : 'Next task preparation failed: ' }}{{ reasonLabel(preparationError, zh) }}</p>
        </div>
        <footer>
          <button type="button" data-testid="ai-prepare" :disabled="preparing || working" @click="ai.refresh"><AppIcon name="sync" :size="16" />{{ zh ? '重新准备' : 'Prepare Again' }}</button>
          <button v-if="startUncertain" type="button" data-testid="ai-recover-start" :disabled="!canRecoverStart" @click="ai.recoverStart"><AppIcon name="sync" :size="16" />{{ zh ? '恢复提交' : 'Recover Submission' }}</button>
          <button v-if="job && !terminal" type="button" :disabled="working" @click="ai.cancel"><AppIcon name="stop" :size="16" />{{ zh ? '取消任务' : 'Cancel Job' }}</button>
          <button v-if="job && job.state !== 'applied' && job.state !== 'discarded'" type="button" :disabled="working" @click="ai.discard"><AppIcon name="trash" :size="16" />{{ zh ? '丢弃' : 'Discard' }}</button>
          <button v-if="job?.state === 'ready'" type="button" data-testid="ai-apply" :disabled="!canApply" @click="apply"><AppIcon name="check" :size="16" />{{ zh ? '导入结果' : 'Import Result' }}</button>
          <button v-else type="button" data-testid="ai-start" :disabled="!canStart" @click="ai.start"><AppIcon name="play" :size="16" />{{ zh ? '开始' : 'Start' }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.ai-backdrop { position: fixed; inset: 0; z-index: 1500; display: grid; place-items: center; padding: 16px; background: rgb(0 0 0 / .45); letter-spacing: 0; }
.ai-dialog { width: min(680px, 100%); max-height: calc(100dvh - 32px); display: flex; flex-direction: column; border: 1px solid var(--theme-border-strong); border-radius: 8px; color: var(--theme-text-primary); background: var(--theme-surface-panel-strong-solid); overflow: hidden; }
header, footer { display: flex; align-items: center; gap: 8px; padding: 12px 16px; flex-shrink: 0; }
header { justify-content: space-between; border-bottom: 1px solid var(--theme-border-soft); }
h2 { display: flex; gap: 8px; align-items: center; font-size: 16px; font-weight: 600; min-width: 0; }
.ai-header-actions { display: flex; gap: 4px; flex-shrink: 0; }
.ai-body { padding: 16px; overflow: auto; min-height: 0; display: grid; gap: 12px; }
.ai-selection-toolbar { display: flex; gap: 12px; align-items: center; }
.ai-selection-toolbar > input { flex: 1; width: 0; }
.ai-selection-toolbar > label { display: flex; gap: 6px; align-items: center; }
input[type=search], select, button { border: 1px solid var(--theme-border-soft); border-radius: 6px; background: var(--theme-surface-card); color: var(--theme-text-primary); padding: 8px; min-width: 0; font-size: 13px; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
button:disabled { opacity: .45; cursor: not-allowed; }
.ai-organ-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2px 12px; max-height: 260px; overflow: auto; }
.ai-organ-list label { display: flex; gap: 8px; align-items: center; min-height: 38px; font-size: 13px; min-width: 0; }
.ai-organ-list input { flex: 0 0 auto; accent-color: var(--theme-accent); }
.ai-organ-list span, p { overflow-wrap: anywhere; }
.ai-count, p { font-size: 12px; color: var(--theme-text-secondary); }
.ai-result { border-top: 1px solid var(--theme-border-soft); padding-top: 12px; display: grid; gap: 6px; font-size: 13px; }
footer { border-top: 1px solid var(--theme-border-soft); flex-wrap: wrap; justify-content: flex-end; }
@media (max-width: 520px) { .ai-organ-list { grid-template-columns: minmax(0, 1fr); } .ai-selection-toolbar { flex-wrap: wrap; } .ai-selection-toolbar > input { flex-basis: 100%; } }
</style>
