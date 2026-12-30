<script setup lang="ts">
import type { ExpectedFusionPetDisplay, ExpectedFusionRegistration } from '@shared/generated/backendApi'
import { computed } from 'vue'
import AppIcon from '../../AppIcon.vue'
import type { FusionRegistrationExportMode } from '../../../services/typedApi'

const props = defineProps<{
  canOpenFolder?: boolean
  english?: boolean
  deriveBlock?: 'unit' | 'upgrade' | 'geometry' | null
  canRetry?: boolean
  reviewed?: (ExpectedFusionPetDisplay & ExpectedFusionRegistration & { sourceUnit?: string }) | null
  confirmGeometry?: boolean
  confirmed?: boolean
  blocked?: boolean
  error?: string | null
  isOpen: boolean
  isSaving?: boolean
  isWeb?: boolean
  mode: FusionRegistrationExportMode
  outputDirectory: string
  savedDirectory?: string | null
  seriesDescription: string
  sourceSeriesDescription: string
}>()

const emit = defineEmits<{
  browse: []
  retry: []
  close: []
  openFolder: []
  save: []
  'update:confirmed': [value: boolean]
  'update:mode': [value: FusionRegistrationExportMode]
  'update:outputDirectory': [value: string]
  'update:seriesDescription': [value: string]
}>()

const canSave = computed(() => {
  if (props.isSaving || props.blocked) {
    return false
  }
  if (props.mode === 'newDicom' && (props.deriveBlock || (props.confirmGeometry && !props.confirmed))) return false
  const hasModeFields = props.mode === 'br' || Boolean(props.seriesDescription.trim())
  return hasModeFields && (props.isWeb || Boolean(props.outputDirectory.trim()))
})

const derivationHint = computed(() => {
  if (props.deriveBlock === 'unit') return props.english
    ? 'Switch PET units to Source before creating a DICOM series. You can still save a .br file.'
    : '请先将 PET 单位切换为原始值（Source）再生成 DICOM。当前可以保存 .br 文件。'
  if (props.deriveBlock === 'upgrade') return props.english
    ? 'Update the server to verify DICOM geometry. You can still save a .br file.'
    : '请升级服务端以校验 DICOM 参考系。当前可以保存 .br 文件。'
  if (props.deriveBlock === 'geometry') return props.english
    ? 'Cannot verify the CT and PET geometry. No DICOM was created. Check both series or save a .br file.'
    : '无法确认 CT 和 PET 的空间信息，未生成 DICOM。请核对两组原片或改存 .br 文件。'
  return props.english ? 'Derive a series on the CT grid with the current registration.'
    : '按当前 CT 网格和配准参数生成派生序列。'
})

const reviewLabel = computed(() => {
  const p = props.reviewed
  if (!p) return ''
  const number = (value: number) => Number(value.toPrecision(6))
  const raw = props.english ? 'Source' : '原始值'
  const unit = p.petUnit === 'source' ? (p.sourceUnit ? `${raw} (${p.sourceUnit})` : raw) : p.petUnit
  const prefix = props.english ? ['Row', 'Column', 'Rotation'] : ['行', '列', '旋转']
  return [
    `${prefix[0]} ${number(p.translateRowMm)} mm`, `${prefix[1]} ${number(p.translateColMm)} mm`,
    `${prefix[2]} ${number(p.rotationDegrees)}°`,
    `PET ${unit} ${number(p.petWindowMin)} – ${number(p.petWindowMax)}`
  ].join(' · ')
})

const saveButtonLabel = computed(() => {
  if (props.isSaving) {
    if (props.english) return props.isWeb ? 'Preparing…' : 'Saving…'
    return props.isWeb ? '生成中...' : '保存中...'
  }
  if (props.english) return props.isWeb ? 'Download' : 'Save'
  return props.isWeb ? '下载' : '保存'
})
</script>

<template>
  <Teleport to="body">
    <div v-if="isOpen" class="fusion-registration-save-dialog" role="presentation">
      <section
        class="fusion-registration-save-dialog__panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fusion-registration-save-title"
      >
        <header class="fusion-registration-save-dialog__header">
          <div class="fusion-registration-save-dialog__title">
            <span class="fusion-registration-save-dialog__title-icon">
              <AppIcon name="save" :size="17" />
            </span>
            <h2 id="fusion-registration-save-title">{{ english ? 'Save registration' : '保存配准结果' }}</h2>
          </div>
          <button
            type="button"
            class="fusion-registration-save-dialog__icon-button"
            :aria-label="english ? 'Close' : '关闭'"
            :disabled="isSaving"
            @click="emit('close')"
          >
            <AppIcon name="close" :size="18" />
          </button>
        </header>

        <div class="fusion-registration-save-dialog__body">
          <div class="fusion-registration-save-dialog__group">
            <div class="fusion-registration-save-dialog__group-title">{{ english ? 'Format' : '保存方式' }}</div>

            <label class="fusion-registration-save-dialog__choice fusion-registration-save-dialog__choice--disabled">
              <input type="radio" value="sourceDicom" disabled />
              <span class="fusion-registration-save-dialog__radio" />
              <span class="fusion-registration-save-dialog__choice-text">
                <strong>{{ english ? 'Overwrite source DICOM' : '写入原始 DICOM' }}</strong>
                <small v-if="english">{{ sourceSeriesDescription }} · Source files are never overwritten.</small>
                <small v-else>序列描述：{{ sourceSeriesDescription }}。当前安全策略不覆盖源文件。</small>
              </span>
            </label>

            <label class="fusion-registration-save-dialog__choice"
              :class="{ 'fusion-registration-save-dialog__choice--disabled': deriveBlock }">
              <input
                data-testid="new-dicom-radio"
                type="radio"
                name="fusion-registration-save-mode"
                value="newDicom"
                :checked="mode === 'newDicom'"
                :disabled="isSaving || blocked || !!deriveBlock"
                @change="emit('update:mode', 'newDicom')"
              />
              <span class="fusion-registration-save-dialog__radio" />
              <span class="fusion-registration-save-dialog__choice-text">
                <strong>{{ english ? 'New DICOM series' : '另存为新的 DICOM' }}</strong>
                <small data-testid="derivation-hint" :role="deriveBlock === 'geometry' ? 'alert' : undefined">{{ derivationHint }}</small>
              </span>
            </label>

            <div class="fusion-registration-save-dialog__field fusion-registration-save-dialog__field--indented">
              <label for="fusion-registration-series-description">{{ english ? 'Series description' : '新序列描述' }}</label>
              <input
                id="fusion-registration-series-description"
                data-testid="series-description-input"
                class="fusion-registration-save-dialog__input"
                :disabled="isSaving || blocked || mode !== 'newDicom'"
                :value="seriesDescription"
                @input="emit('update:seriesDescription', ($event.target as HTMLInputElement).value)"
              />
            </div>

            <label class="fusion-registration-save-dialog__choice">
              <input
                data-testid="br-radio"
                type="radio"
                name="fusion-registration-save-mode"
                value="br"
                :checked="mode === 'br'"
                :disabled="isSaving || blocked"
                @change="emit('update:mode', 'br')"
              />
              <span class="fusion-registration-save-dialog__radio" />
              <span class="fusion-registration-save-dialog__choice-text">
                <strong>{{ english ? 'Registration file (.br)' : '保存为 .br 文件' }}</strong>
                <small>{{ english ? 'Store both series, PET units, window, translation and rotation.' : '保存当前序列匹配、PET 单位、窗口和平移/旋转参数。' }}</small>
              </span>
            </label>
          </div>

          <div v-if="reviewLabel" class="fusion-registration-save-dialog__review" data-testid="review-registration">
            {{ reviewLabel }}
            <label v-if="confirmGeometry && mode === 'newDicom'">
              <input
                type="checkbox"
                data-testid="confirm-registration-alignment"
                :checked="confirmed"
                :disabled="isSaving || blocked"
                @change="emit('update:confirmed', ($event.target as HTMLInputElement).checked)"
              />
              <span>{{ english
                ? 'CT and PET do not share a confirmed frame of reference. I checked the alignment before creating this DICOM series.'
                : 'CT 与 PET 未确认使用同一参考系。我已核对叠加位置，确认按此配准生成 DICOM。' }}</span>
            </label>
          </div>

          <div v-if="!isWeb" class="fusion-registration-save-dialog__group">
            <div class="fusion-registration-save-dialog__field">
              <label for="fusion-registration-output-path">{{ english ? 'Output folder' : '输出路径' }}</label>
              <div class="fusion-registration-save-dialog__path">
                <input
                  id="fusion-registration-output-path"
                  data-testid="output-directory-input"
                  class="fusion-registration-save-dialog__input"
                  :disabled="isSaving || blocked"
                  :value="outputDirectory"
                  @input="emit('update:outputDirectory', ($event.target as HTMLInputElement).value)"
                />
                <button
                  type="button"
                  class="fusion-registration-save-dialog__small-button"
                  data-testid="browse-button"
                  :title="english ? 'Choose output folder' : '选择输出文件夹'"
                  :disabled="isSaving || blocked"
                  @click="emit('browse')"
                >
                  ...
                </button>
              </div>
            </div>
          </div>

          <div v-if="error" class="fusion-registration-save-dialog__status fusion-registration-save-dialog__status--error" role="alert">
            {{ error }}
          </div>
          <div v-else-if="savedDirectory && !isWeb" class="fusion-registration-save-dialog__status fusion-registration-save-dialog__status--success">
            {{ english ? 'Saved in' : '已保存到' }} {{ savedDirectory }}
          </div>
        </div>

        <footer class="fusion-registration-save-dialog__footer">
          <button
            v-if="!isWeb"
            type="button"
            class="fusion-registration-save-dialog__secondary"
            data-testid="open-folder-button"
            :disabled="!canOpenFolder || isSaving"
            @click="emit('openFolder')"
          >
            {{ english ? 'Open folder' : '打开文件夹' }}
          </button>
          <button
            type="button"
            class="fusion-registration-save-dialog__secondary"
            :disabled="isSaving"
            @click="emit('close')"
          >
            {{ english ? 'Cancel' : '取消' }}
          </button>
          <button
            v-if="canRetry"
            type="button"
            class="fusion-registration-save-dialog__primary"
            data-testid="retry-registration"
            :disabled="isSaving"
            @click="emit('retry')"
          >
            {{ english ? 'Check again' : '重新核对' }}
          </button>
          <button
            v-else
            type="button"
            class="fusion-registration-save-dialog__primary"
            data-testid="save-button"
            :disabled="!canSave"
            @click="emit('save')"
          >
            {{ saveButtonLabel }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.fusion-registration-save-dialog__review {
  font-size: 13px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.fusion-registration-save-dialog__review label {
  display: flex;
  align-items: start;
  gap: 8px;
  padding: 8px 0;
  cursor: pointer;
}

.fusion-registration-save-dialog__review input {
  margin-top: 3px;
  flex: none;
}

.fusion-registration-save-dialog {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: grid;
  place-items: center;
  padding: 18px;
  background: color-mix(in srgb, var(--theme-overlay-scrim, rgba(0, 0, 0, 0.56)) 82%, transparent);
  backdrop-filter: blur(4px);
}

.fusion-registration-save-dialog__panel {
  width: min(620px, calc(100vw - 32px));
  max-height: min(760px, calc(100vh - 32px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 76%, transparent);
  border-radius: 10px;
  background: var(--theme-surface-panel-strong-solid);
  color: var(--theme-text-primary);
  box-shadow: 0 20px 52px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.05);
}

.fusion-registration-save-dialog__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 46px;
  padding: 0 10px 0 16px;
  border-bottom: 1px solid color-mix(in srgb, var(--theme-border-subtle) 82%, transparent);
  background: color-mix(in srgb, var(--theme-surface-card) 72%, transparent);
}

.fusion-registration-save-dialog__title {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  gap: 9px;
}

.fusion-registration-save-dialog__title h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  letter-spacing: 0;
}

.fusion-registration-save-dialog__title-icon,
.fusion-registration-save-dialog__icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}

.fusion-registration-save-dialog__title-icon {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--theme-accent) 16%, transparent);
  color: var(--theme-accent);
}

.fusion-registration-save-dialog__icon-button {
  width: 32px;
  height: 32px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--theme-text-secondary);
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.fusion-registration-save-dialog__icon-button:enabled:hover {
  border-color: color-mix(in srgb, var(--theme-border-strong) 56%, transparent);
  background: color-mix(in srgb, var(--theme-surface-card) 70%, transparent);
  color: var(--theme-text-primary);
}

.fusion-registration-save-dialog__body {
  overflow-y: auto;
  padding: 16px 18px 12px;
  font-size: 13px;
}

.fusion-registration-save-dialog__group + .fusion-registration-save-dialog__group,
.fusion-registration-save-dialog__status {
  margin-top: 14px;
}

.fusion-registration-save-dialog__group-title {
  margin-bottom: 9px;
  color: var(--theme-text-secondary);
  font-size: 12px;
  font-weight: 650;
}

.fusion-registration-save-dialog__choice {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  gap: 9px;
  align-items: flex-start;
  padding: 8px 9px;
  border: 1px solid transparent;
  border-radius: 8px;
  cursor: pointer;
}

.fusion-registration-save-dialog__choice:hover {
  border-color: color-mix(in srgb, var(--theme-border-subtle) 70%, transparent);
  background: color-mix(in srgb, var(--theme-surface-card) 42%, transparent);
}

.fusion-registration-save-dialog__choice--disabled {
  cursor: not-allowed;
  opacity: 0.62;
}

.fusion-registration-save-dialog__choice--disabled:hover {
  border-color: transparent;
  background: transparent;
}

.fusion-registration-save-dialog__choice input[type='radio'] {
  position: absolute;
  opacity: 0;
  pointer-events: none;
}

.fusion-registration-save-dialog__radio {
  display: inline-flex;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 86%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 90%, transparent);
  box-shadow: inset 0 0 0 3px color-mix(in srgb, var(--theme-surface-panel-strong-solid) 92%, transparent);
}

.fusion-registration-save-dialog__choice input[type='radio']:checked + .fusion-registration-save-dialog__radio {
  border-color: var(--theme-accent);
  background: var(--theme-accent);
}

.fusion-registration-save-dialog__choice-text {
  display: grid;
  min-width: 0;
  gap: 2px;
}

.fusion-registration-save-dialog__choice-text strong {
  font-size: 13.5px;
  font-weight: 650;
}

.fusion-registration-save-dialog__choice-text small {
  color: var(--theme-text-secondary);
  font-size: 12px;
  line-height: 1.45;
}

.fusion-registration-save-dialog__field {
  display: grid;
  gap: 6px;
}

.fusion-registration-save-dialog__field--indented {
  margin: 2px 9px 6px 36px;
}

.fusion-registration-save-dialog__field label {
  color: var(--theme-text-secondary);
  font-size: 12px;
  font-weight: 600;
}

.fusion-registration-save-dialog__path {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 34px;
  gap: 8px;
}

.fusion-registration-save-dialog__input {
  width: 100%;
  min-width: 0;
  height: 34px;
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 72%, transparent);
  border-radius: 7px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 92%, transparent);
  color: var(--theme-text-primary);
  padding: 0 10px;
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.fusion-registration-save-dialog__input:focus {
  border-color: color-mix(in srgb, var(--theme-accent) 60%, var(--theme-border-strong));
  box-shadow: var(--theme-focus-ring);
}

.fusion-registration-save-dialog__input:disabled {
  opacity: 0.58;
}

.fusion-registration-save-dialog__small-button,
.fusion-registration-save-dialog__primary,
.fusion-registration-save-dialog__secondary {
  border: 1px solid color-mix(in srgb, var(--theme-border-strong) 74%, transparent);
  border-radius: 7px;
  background: color-mix(in srgb, var(--theme-surface-card) 78%, transparent);
  color: var(--theme-text-primary);
  font-weight: 650;
  transition: border-color 0.15s ease, background 0.15s ease, opacity 0.15s ease;
}

.fusion-registration-save-dialog__small-button {
  height: 34px;
  min-width: 0;
  font-size: 15px;
}

.fusion-registration-save-dialog__small-button:enabled:hover,
.fusion-registration-save-dialog__secondary:enabled:hover {
  border-color: color-mix(in srgb, var(--theme-accent) 42%, var(--theme-border-strong));
  background: color-mix(in srgb, var(--theme-accent) 8%, var(--theme-surface-card));
}

.fusion-registration-save-dialog__status {
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 12px;
  line-height: 1.45;
}

.fusion-registration-save-dialog__status--error {
  border: 1px solid color-mix(in srgb, var(--theme-status-danger) 42%, transparent);
  background: color-mix(in srgb, var(--theme-status-danger) 10%, transparent);
  color: var(--theme-status-danger-text);
}

.fusion-registration-save-dialog__status--success {
  border: 1px solid color-mix(in srgb, var(--theme-status-success) 42%, transparent);
  background: color-mix(in srgb, var(--theme-status-success) 10%, transparent);
  color: var(--theme-status-success-text);
}

.fusion-registration-save-dialog__footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px 16px;
  border-top: 1px solid color-mix(in srgb, var(--theme-border-subtle) 70%, transparent);
}

.fusion-registration-save-dialog__primary,
.fusion-registration-save-dialog__secondary {
  min-width: 92px;
  height: 34px;
  padding: 0 14px;
  font-size: 13px;
}

.fusion-registration-save-dialog__primary {
  border-color: color-mix(in srgb, var(--theme-accent) 64%, var(--theme-border-strong));
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--theme-accent) 86%, white 8%),
    var(--theme-accent-strong)
  );
  color: var(--theme-accent-contrast);
}

.fusion-registration-save-dialog__primary:enabled:hover {
  filter: brightness(1.06);
}

.fusion-registration-save-dialog__primary:disabled,
.fusion-registration-save-dialog__secondary:disabled,
.fusion-registration-save-dialog__small-button:disabled,
.fusion-registration-save-dialog__icon-button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

@media (max-width: 560px) {
  .fusion-registration-save-dialog {
    padding: 10px;
  }

  .fusion-registration-save-dialog__panel {
    width: calc(100vw - 20px);
  }

  .fusion-registration-save-dialog__body {
    padding: 14px;
  }

  .fusion-registration-save-dialog__field--indented {
    margin-left: 0;
  }

  .fusion-registration-save-dialog__footer {
    flex-wrap: wrap;
    padding: 12px 14px 14px;
  }

  .fusion-registration-save-dialog__primary,
  .fusion-registration-save-dialog__secondary {
    flex: 1 1 120px;
  }
}
</style>
