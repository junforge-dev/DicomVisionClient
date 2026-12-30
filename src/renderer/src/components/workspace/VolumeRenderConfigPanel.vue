<script setup lang="ts">
import { computed, ref } from 'vue'
import { useUiLocale } from '../../composables/ui/useUiLocale'
import type { VolumeInterpolationMode, VolumeLayerConfig, VolumeLightingConfig, VolumeRenderConfig } from '../../types/viewer'
import AppIcon from '../AppIcon.vue'

type PanelTabKey = 'tissue' | 'lighting'

const props = defineProps<{
  config: VolumeRenderConfig
  sourceViewId?: string | null
  volumeValueUnit?: 'HU' | null
  embedded?: boolean
}>()

const emit = defineEmits<{
  close: []
  configChange: [config: VolumeRenderConfig, sourceViewId: string | null]
}>()

const activeTab = ref<PanelTabKey>('tissue')
const { locale, volumeCopy } = useUiLocale()
const windowWidthLabel = computed(() => volumeCopy.value.windowWidth + (props.volumeValueUnit === 'HU' ? ' (HU)' : ''))
const windowLevelLabel = computed(() => volumeCopy.value.windowLevel + (props.volumeValueUnit === 'HU' ? ' (HU)' : ''))
const closePanelLabel = computed(() => (locale.value === 'zh-CN' ? '关闭 3D 参数' : 'Close 3D parameters'))

const interpolationOptions = computed<Array<{ value: VolumeInterpolationMode; label: string }>>(() => [
  { value: 'nearest', label: volumeCopy.value.nearest },
  { value: 'linear', label: volumeCopy.value.linear },
  { value: 'cubic', label: volumeCopy.value.cubic }
])

const CT_SLIDER_FACTOR = 2

interface MrWindowRange {
  preset: string
  widthMin: number
  widthMax: number
  levelMin: number
  levelMax: number
  step: number
}

// MR presets are calibrated to each volume. Keep the scale fixed during a drag
// and while processing its echo, so that moving the thumb does not move the track.
const mrRanges = computed<Record<string, MrWindowRange>>((previous) => {
  const { preset, layers } = props.config
  const ranges: Record<string, MrWindowRange> = {}
  if (!preset.startsWith('mr')) return ranges

  for (const { key, ww, wl } of layers) {
    const prior = previous?.[key]
    if (prior?.preset === preset && ww >= prior.widthMin && ww <= prior.widthMax &&
        wl >= prior.levelMin && wl <= prior.levelMax) {
      ranges[key] = prior
      continue
    }

    const span = Math.abs(ww) || Math.abs(wl) || 1
    const step = span / 1024
    ranges[key] = {
      preset,
      widthMin: ww > 0 ? step : ww - 2 * span,
      widthMax: ww + 3 * span,
      levelMin: wl - 2 * span,
      levelMax: wl + 2 * span,
      step
    }
  }
  return ranges
})

function getLayerLabel(layer: VolumeLayerConfig): string {
  const copy = volumeCopy.value
  const labels: Partial<Record<string, string>> = {
    bone: copy.bone,
    blood: copy.blood,
    muscle: copy.muscle,
    softTissue: copy.softTissue,
    lung: copy.lung,
    custom: copy.custom
  }

  return labels[layer.key] ?? layer.label
}

function windowText(layer: VolumeLayerConfig, field: 'ww' | 'wl'): string {
  const value = layer[field]
  return String(mrRanges.value[layer.key] ? Number(value.toPrecision(10)) : Math.round(value))
}

function sliderValue(layer: VolumeLayerConfig, field: 'ww' | 'wl'): number {
  return mrRanges.value[layer.key] ? layer[field] : Math.round(layer[field] * CT_SLIDER_FACTOR)
}

function updateWindow(key: string, field: 'ww' | 'wl', event: Event): void {
  const value = (event.target as HTMLInputElement).valueAsNumber
  if (Number.isFinite(value)) {
    updateLayer(key, { [field]: mrRanges.value[key] ? value : Math.round(value / CT_SLIDER_FACTOR) })
  }
}

function updateLayer(layerKey: string, patch: Partial<VolumeLayerConfig>): void {
  emit('configChange', {
    ...props.config,
    layers: props.config.layers.map((layer) =>
      layer.key === layerKey
        ? {
            ...layer,
            ...patch
          }
        : layer
    )
  }, props.sourceViewId ?? null)
}

function updateLighting(patch: Partial<VolumeLightingConfig>): void {
  emit('configChange', {
    ...props.config,
    lighting: {
      ...props.config.lighting,
      ...patch
    }
  }, props.sourceViewId ?? null)
}
</script>

<template>
  <div
    class="volume-config-panel theme-shell-panel w-[352px] max-w-[calc(100vw-2.5rem)] rounded-[20px] px-3 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.04),0_18px_38px_rgba(0,0,0,0.34)] backdrop-blur"
    :class="{ 'volume-config-panel--embedded': embedded }"
  >
    <div v-if="!embedded" class="mb-3 flex items-center justify-between gap-3">
      <div class="min-w-0">
        <div class="text-[10px] font-semibold uppercase tracking-[0.22em] text-[var(--theme-text-muted)]">{{ volumeCopy.parameters }}</div>
        <div class="mt-0.5 text-[13px] font-medium text-[var(--theme-text-primary)]">{{ props.config.preset.toUpperCase() }}</div>
      </div>
      <div class="flex shrink-0 items-center gap-2">
        <div class="rounded-full border border-[var(--theme-border-strong)] bg-[color:color-mix(in_srgb,var(--theme-accent)_10%,transparent)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-[color:color-mix(in_srgb,var(--theme-text-primary)_72%,var(--theme-accent))]">
          {{ props.config.blendMode }}
        </div>
        <button
          type="button"
          class="volume-config-close-button"
          :aria-label="closePanelLabel"
          :title="closePanelLabel"
          @click="emit('close')"
        >
          <AppIcon name="close" :size="15" />
        </button>
      </div>
    </div>

    <div class="mb-3 grid grid-cols-2 gap-1 rounded-[14px] border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] p-1">
      <button
        class="rounded-[10px] px-2 py-1.5 text-[11px] font-medium transition"
        :class="
          activeTab === 'tissue'
            ? 'bg-[color:color-mix(in_srgb,var(--theme-accent)_16%,transparent)] text-[var(--theme-text-primary)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--theme-accent)_18%,transparent)]'
            : 'text-[var(--theme-text-secondary)] hover:bg-[var(--theme-surface-card)]'
        "
        type="button"
        @click="activeTab = 'tissue'"
      >
        {{ volumeCopy.tissue }}
      </button>
      <button
        class="rounded-[10px] px-2 py-1.5 text-[11px] font-medium transition"
        :class="
          activeTab === 'lighting'
            ? 'bg-[color:color-mix(in_srgb,var(--theme-accent)_16%,transparent)] text-[var(--theme-text-primary)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--theme-accent)_18%,transparent)]'
            : 'text-[var(--theme-text-secondary)] hover:bg-[var(--theme-surface-card)]'
        "
        type="button"
        @click="activeTab = 'lighting'"
      >
        {{ volumeCopy.lighting }}
      </button>
    </div>

    <div v-if="activeTab === 'tissue'" class="volume-config-panel__scroll space-y-2 overflow-y-auto pr-1">
      <div
        v-for="layer in props.config.layers"
        :key="layer.key"
        class="rounded-[16px] border px-3 py-2.5 transition"
        :class="
          layer.enabled
            ? 'border-[var(--theme-border-strong)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--theme-accent)_16%,transparent),var(--theme-surface-card-soft))] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--theme-accent)_8%,transparent)]'
            : 'border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)]'
        "
      >
        <div class="flex items-center justify-between gap-2">
          <label
            class="flex items-center gap-2 text-[12px] font-medium"
            :class="layer.enabled ? 'text-[var(--theme-text-primary)]' : 'text-[var(--theme-text-primary)]'"
          >
            <input
              class="h-4 w-4 rounded border-[var(--theme-border-soft)] bg-[var(--theme-surface-panel-strong)] accent-[var(--theme-accent)]"
              type="checkbox"
              :checked="layer.enabled"
              @change="updateLayer(layer.key, { enabled: ($event.target as HTMLInputElement).checked })"
            />
            <span>{{ getLayerLabel(layer) }}</span>
          </label>
          <div class="flex items-center gap-1.5">
            <input
              class="h-6 w-8 rounded-md border border-[var(--theme-border-soft)] bg-transparent p-0"
              type="color"
              :value="layer.colorStart"
              @input="updateLayer(layer.key, { colorStart: ($event.target as HTMLInputElement).value })"
            />
            <input
              class="h-6 w-8 rounded-md border border-[var(--theme-border-soft)] bg-transparent p-0"
              type="color"
              :value="layer.colorEnd"
              @input="updateLayer(layer.key, { colorEnd: ($event.target as HTMLInputElement).value })"
            />
          </div>
        </div>

        <div class="mt-2 space-y-2">
          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">
              <span>{{ windowWidthLabel }}</span>
              <span>{{ windowText(layer, 'ww') }}</span>
            </div>
            <input
              class="w-full accent-[var(--theme-accent)]"
              type="range"
              :aria-label="getLayerLabel(layer) + ' ' + windowWidthLabel"
              :aria-valuetext="windowText(layer, 'ww')"
              :min="mrRanges[layer.key]?.widthMin ?? -4000"
              :max="mrRanges[layer.key]?.widthMax ?? 6000"
              :step="mrRanges[layer.key]?.step ?? 1"
              :value="sliderValue(layer, 'ww')"
              @input="updateWindow(layer.key, 'ww', $event)"
            />
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">
              <span>{{ windowLevelLabel }}</span>
              <span>{{ windowText(layer, 'wl') }}</span>
            </div>
            <input
              class="w-full accent-[var(--theme-accent)]"
              type="range"
              :aria-label="getLayerLabel(layer) + ' ' + windowLevelLabel"
              :aria-valuetext="windowText(layer, 'wl')"
              :min="mrRanges[layer.key]?.levelMin ?? -2000"
              :max="mrRanges[layer.key]?.levelMax ?? 6000"
              :step="mrRanges[layer.key]?.step ?? 1"
              :value="sliderValue(layer, 'wl')"
              @input="updateWindow(layer.key, 'wl', $event)"
            />
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">
              <span>{{ volumeCopy.opacity }}</span>
              <span>{{ layer.opacity.toFixed(2) }}</span>
            </div>
            <input
              class="w-full accent-[var(--theme-accent)]"
              type="range"
              min="0"
              max="1"
              step="0.01"
              :value="layer.opacity"
              @input="updateLayer(layer.key, { opacity: Number(($event.target as HTMLInputElement).value) })"
            />
          </div>
        </div>
      </div>
    </div>

    <div v-else class="volume-config-panel__scroll space-y-2 overflow-y-auto pr-1">
      <div
        class="rounded-[16px] border border-[var(--theme-border-strong)] bg-[linear-gradient(180deg,color-mix(in_srgb,var(--theme-accent)_14%,transparent),var(--theme-surface-card-soft))] px-3 py-2.5"
      >
        <label class="flex items-center justify-between gap-3 text-[12px] font-medium text-[var(--theme-text-primary)]">
          <span>{{ volumeCopy.enableShading }}</span>
          <input
            class="h-4 w-4 rounded border-[var(--theme-border-soft)] bg-[var(--theme-surface-panel-strong)] accent-[var(--theme-accent)]"
            type="checkbox"
            :checked="props.config.lighting.shading"
            @change="updateLighting({ shading: ($event.target as HTMLInputElement).checked })"
          />
        </label>
      </div>

      <div
        class="rounded-[16px] border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] px-3 py-2.5"
      >
        <div class="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">{{ volumeCopy.interpolation }}</div>
        <div class="grid grid-cols-3 gap-1">
          <label
            v-for="option in interpolationOptions"
            :key="option.value"
            class="flex cursor-pointer items-center justify-center rounded-[10px] border px-2 py-1.5 text-[11px] font-medium transition"
            :class="
              props.config.lighting.interpolation === option.value
                ? 'border-[var(--theme-border-strong)] bg-[color:color-mix(in_srgb,var(--theme-accent)_14%,transparent)] text-[var(--theme-text-primary)]'
                : 'border-[var(--theme-border-soft)] bg-[var(--theme-surface-card)] text-[var(--theme-text-secondary)] hover:bg-[var(--theme-surface-card-soft)]'
            "
          >
            <input
              class="sr-only"
              type="radio"
              name="volume-interpolation"
              :value="option.value"
              :checked="props.config.lighting.interpolation === option.value"
              @change="updateLighting({ interpolation: option.value })"
            />
            <span>{{ option.label }}</span>
          </label>
        </div>
      </div>

      <div
        class="rounded-[16px] border border-[var(--theme-border-soft)] bg-[var(--theme-surface-card-soft)] px-3 py-2.5"
      >
        <div class="space-y-2">
          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">
              <span>{{ volumeCopy.ambient }}</span>
              <span>{{ props.config.lighting.ambient.toFixed(2) }}</span>
            </div>
            <input
              class="w-full accent-[var(--theme-accent)]"
              type="range"
              min="0"
              max="1"
              step="0.01"
              :value="props.config.lighting.ambient"
              @input="updateLighting({ ambient: Number(($event.target as HTMLInputElement).value) })"
            />
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">
              <span>{{ volumeCopy.diffuse }}</span>
              <span>{{ props.config.lighting.diffuse.toFixed(2) }}</span>
            </div>
            <input
              class="w-full accent-[var(--theme-accent)]"
              type="range"
              min="0"
              max="1"
              step="0.01"
              :value="props.config.lighting.diffuse"
              @input="updateLighting({ diffuse: Number(($event.target as HTMLInputElement).value) })"
            />
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">
              <span>{{ volumeCopy.specular }}</span>
              <span>{{ props.config.lighting.specular.toFixed(2) }}</span>
            </div>
            <input
              class="w-full accent-[var(--theme-accent)]"
              type="range"
              min="0"
              max="1"
              step="0.01"
              :value="props.config.lighting.specular"
              @input="updateLighting({ specular: Number(($event.target as HTMLInputElement).value) })"
            />
          </div>

          <div class="space-y-1">
            <div class="flex items-center justify-between text-[10px] uppercase tracking-[0.14em] text-[var(--theme-text-muted)]">
              <span>{{ volumeCopy.roughness }}</span>
              <span>{{ props.config.lighting.roughness.toFixed(2) }}</span>
            </div>
            <input
              class="w-full accent-[var(--theme-accent)]"
              type="range"
              min="0"
              max="1"
              step="0.01"
              :value="props.config.lighting.roughness"
              @input="updateLighting({ roughness: Number(($event.target as HTMLInputElement).value) })"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.volume-config-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.volume-config-panel--embedded {
  width: 100% !important;
  height: 100%;
  max-width: 100% !important;
  border: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
  padding: 0 !important;
}

.volume-config-panel__scroll {
  max-height: min(62vh, 540px);
}

.volume-config-panel--embedded .volume-config-panel__scroll {
  flex: 1 1 auto;
  max-height: none;
  min-height: 0;
}

.volume-config-close-button {
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--theme-border-soft) 88%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--theme-surface-card-soft) 86%, transparent);
  color: var(--theme-text-secondary);
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    color 150ms ease;
}

.volume-config-close-button:hover {
  border-color: color-mix(in srgb, var(--theme-accent) 36%, transparent);
  background: color-mix(in srgb, var(--theme-accent) 12%, transparent);
  color: var(--theme-text-primary);
}
</style>
