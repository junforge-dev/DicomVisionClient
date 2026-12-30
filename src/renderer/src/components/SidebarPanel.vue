<script setup lang="ts">
import { pacsAvailable } from '../platform/webPacs'
import { computed, ref, watch } from 'vue'
import type { ConnectionState, FolderSeriesItem, ViewType } from '../types/viewer'
import type { LoadFolderResponse } from '../services/typedApi'
import SidebarBrandPanel from './sidebar/SidebarBrandPanel.vue'
import SidebarCollapsedRail from './sidebar/SidebarCollapsedRail.vue'
import SidebarPacsEntry from './sidebar/SidebarPacsEntry.vue'
import SidebarQuickActions from './sidebar/SidebarQuickActions.vue'
import SidebarSeriesList from './sidebar/SidebarSeriesList.vue'
import SidebarStatusFooter from './sidebar/SidebarStatusFooter.vue'
import { useUiPreferences } from '../composables/ui/useUiPreferences'
import { useUiLocale } from '../composables/ui/useUiLocale'
import { isDicomSegSeries, resolveInitialSeriesViewType } from '../composables/workspace/views/seriesViewSupport'
import { getSeriesMetaLabel } from './sidebar/seriesMetadata'
import { buildSeriesTreeGroups } from './sidebar/seriesGrouping'
import { seriesPositions, sourceCaption } from './sidebar/seriesPositions'
import { getSeriesFallbackLabel, getSeriesThumbnailSrc } from './sidebar/seriesThumbnail'
import type { WebUploadPickMode } from '../platform/runtime'
import { useViewerDialog } from '../useViewerDialog'
import ViewerDialogWait from '../ViewerDialogWait.vue'

const props = defineProps<{
  workspaceEpoch?: number
  hasMacWindowControls: boolean
  viewerFolderSourceMode: 'desktop-picker' | 'web-upload' | 'server-sample'
  viewerPlatform: 'desktop' | 'web'
  connectionState: ConnectionState
  hasSelectedSeries: boolean
  isLoadingFolder: boolean
  isSidebarCollapsed: boolean
  selectedSeriesId: string
  seriesList: FolderSeriesItem[]
}>()

const emit = defineEmits<{
  compareSeries: [sourceSeriesId: string, targetSeriesId: string]
  chooseFolder: [mode?: WebUploadPickMode]
  openKeySlice: [seriesId: string, sliceIndex: number, dataVersion: string]
  openView: [viewType: ViewType]
  openPetCtFusion: [ctSeriesId: string, petSeriesId: string]
  openSeg: [seriesId: string]
  openSeriesView: [seriesId: string, viewType: ViewType]
  removeSeries: [seriesId: string]
  pacsSeriesLoaded: [response: LoadFolderResponse]
  selectSeries: [seriesId: string]
  toggleSidebar: []
}>()

const settingsDialog = useViewerDialog('SidebarSettingsDialog', () => import('./sidebar/SidebarSettingsDialog.vue'))
const pacsDialog = useViewerDialog('PacsBrowserDialog', () => import('./sidebar/PacsBrowserDialog.vue'))
const { component: SidebarSettingsDialog, open: isMenuOpen } = settingsDialog
const { component: PacsBrowserDialog, open: isPacsBrowserOpen } = pacsDialog
const pendingDialog = computed(() => [settingsDialog, pacsDialog]
  .find(dialog => dialog.open.value && !dialog.component.value))

function cancelDialogLoad(): void {
  if (pendingDialog.value) pendingDialog.value.open.value = false
}

const settingsInitialSection = ref<string | null>(null)
const hoveredSeriesId = ref('')
watch(() => props.workspaceEpoch, () => {
  isPacsBrowserOpen.value = false
  hoveredSeriesId.value = ''
}, { flush: 'sync' })
const hoveredSeries = computed(() => props.seriesList.find(row => row.seriesId === hoveredSeriesId.value))
const hoveredSeriesCardStyle = ref<Record<string, string>>({})
const { pacsPreference } = useUiPreferences()
const { t, locale } = useUiLocale()
const railTitles = computed(() => {
  const positions = seriesPositions(buildSeriesTreeGroups(props.seriesList, locale.value), t('unnamedSeries'))
  return new Map([...positions].map(([id, position]) => [id, sourceCaption(position, locale.value === 'zh-CN')]))
})

const isPacsEntryVisible = computed(() => (
  pacsAvailable && pacsPreference.value.enabled &&
  pacsPreference.value.profiles.some((profile) => profile.enabled)
))
const selectedSeries = computed(() =>
  props.seriesList.find((item) => item.seriesId === props.selectedSeriesId) ?? null
)

const connectionIcon = computed(() => {
  if (props.connectionState === 'connected') return 'connected'
  if (
    props.connectionState === 'starting' ||
    props.connectionState === 'connecting' ||
    props.connectionState === 'reconnecting'
  ) return 'connecting'
  return 'disconnected'
})

const connectionToneClass = computed(() => {
  if (props.connectionState === 'connected') return 'theme-connection-tone theme-connection-tone--connected'
  if (
    props.connectionState === 'starting' ||
    props.connectionState === 'connecting' ||
    props.connectionState === 'reconnecting'
  ) {
    return 'theme-connection-tone theme-connection-tone--connecting'
  }
  return 'theme-connection-tone theme-connection-tone--disconnected'
})

const connectionDotClass = computed(() => {
  if (props.connectionState === 'connected') return 'theme-connection-dot theme-connection-dot--connected'
  if (
    props.connectionState === 'starting' ||
    props.connectionState === 'connecting' ||
    props.connectionState === 'reconnecting'
  ) {
    return 'theme-connection-dot theme-connection-dot--connecting'
  }
  return 'theme-connection-dot theme-connection-dot--disconnected'
})

function handleOpenSeriesView(seriesId: string, viewType: ViewType): void {
  emit('openSeriesView', seriesId, viewType)
}

function openDefaultSeries(seriesId: string): void {
  const series = props.seriesList.find((item) => item.seriesId === seriesId) ?? null
  if (isDicomSegSeries(series)) emit('openSeg', seriesId)
  else emit('openSeriesView', seriesId, resolveInitialSeriesViewType(series))
}

function handleCompareSeries(sourceSeriesId: string, targetSeriesId: string): void {
  emit('compareSeries', sourceSeriesId, targetSeriesId)
}

function handleOpenPetCtFusion(ctSeriesId: string, petSeriesId: string): void {
  emit('openPetCtFusion', ctSeriesId, petSeriesId)
}

function openMenu(): void {
  settingsInitialSection.value = null
  isMenuOpen.value = true
}

function openSettings(sectionKey?: string | null): void {
  settingsInitialSection.value = sectionKey ?? null
  isMenuOpen.value = true
}

function closeMenu(): void {
  isMenuOpen.value = false
}

defineExpose({
  openSettings
})

function openPacsBrowser(): void {
  isPacsBrowserOpen.value = true
}

function closePacsBrowser(): void {
  isPacsBrowserOpen.value = false
}

function showSeriesHoverCard(event: MouseEvent | FocusEvent, series: FolderSeriesItem): void {
  const target = event.currentTarget
  if (!(target instanceof HTMLElement)) return
  const rect = target.getBoundingClientRect()
  hoveredSeriesId.value = series.seriesId
  hoveredSeriesCardStyle.value = {
    left: `${rect.right + 14}px`,
    top: `${rect.top + rect.height / 2}px`
  }
}

function hideSeriesHoverCard(): void {
  hoveredSeriesId.value = ''
}
</script>

<template>
  <aside
    class="sidebar-shell min-h-0 min-w-0"
    :class="{ 'sidebar-shell--mac-window-controls': hasMacWindowControls }"
  >
    <div class="flex h-full flex-col gap-2.5">
      <template v-if="!isSidebarCollapsed">
        <SidebarBrandPanel :viewer-platform="viewerPlatform" />
        <div class="sidebar-source-group">
          <SidebarQuickActions :has-selected-series="hasSelectedSeries" :selected-series="selectedSeries" :viewer-folder-source-mode="viewerFolderSourceMode" :viewer-platform="viewerPlatform" @choose-folder="emit('chooseFolder', $event)" @open-view="emit('openView', $event)" />
          <div v-if="isPacsEntryVisible" class="sidebar-source-divider"></div>
          <SidebarPacsEntry v-if="isPacsEntryVisible" :pacs-preference="pacsPreference" @open="openPacsBrowser" />
        </div>
        <SidebarSeriesList :key="workspaceEpoch" :is-loading-folder="isLoadingFolder" :selected-series-id="selectedSeriesId" :series-list="seriesList" :viewer-platform="viewerPlatform" @compare-series="handleCompareSeries" @open-key-slice="(seriesId, sliceIndex, dataVersion) => emit('openKeySlice', seriesId, sliceIndex, dataVersion)" @open-pet-ct-fusion="handleOpenPetCtFusion" @open-seg="emit('openSeg', $event)" @open-series-view="handleOpenSeriesView" @remove-series="emit('removeSeries', $event)" @select-series="emit('selectSeries', $event)" />
        <SidebarStatusFooter :connection-dot-class="connectionDotClass" :connection-icon="connectionIcon" :connection-state="connectionState" :connection-tone-class="connectionToneClass" @open-menu="openMenu" @toggle-sidebar="emit('toggleSidebar')" />
      </template>

      <template v-else>
        <SidebarCollapsedRail
          :source-titles="railTitles"
          :connection-dot-class="connectionDotClass"
          :connection-icon="connectionIcon"
          :connection-tone-class="connectionToneClass"
          :selected-series-id="selectedSeriesId"
          :series-list="seriesList"
          :viewer-platform="viewerPlatform"
          @hide-series-hover-card="hideSeriesHoverCard"
          @open-menu="openMenu"
          @open-series-view="openDefaultSeries"
          @select-series="emit('selectSeries', $event)"
          @show-series-hover-card="showSeriesHoverCard"
          @toggle-sidebar="emit('toggleSidebar')"
        />
      </template>
    </div>
  </aside>

  <Teleport to="body">
    <div v-if="hoveredSeries && isSidebarCollapsed" class="theme-shell-panel fixed z-[1200] w-64 -translate-y-1/2 rounded-2xl border p-3 text-left shadow-[0_18px_40px_rgba(0,0,0,0.4)]" :style="hoveredSeriesCardStyle">
      <div class="mb-2 flex items-start justify-between gap-2">
        <div class="hover-series-thumbnail">
          <img v-if="getSeriesThumbnailSrc(hoveredSeries)" :src="getSeriesThumbnailSrc(hoveredSeries)" :alt="hoveredSeries.seriesDescription || t('unnamedSeries')" loading="lazy" decoding="async" draggable="false" />
          <span v-else>{{ getSeriesFallbackLabel(hoveredSeries) }}</span>
        </div>
        <span class="min-w-0 flex-1 truncate text-sm font-semibold text-[var(--theme-text-primary)]">{{ railTitles.get(hoveredSeries.seriesId) }}</span>
      </div>
      <div class="text-[11px] leading-5 text-[var(--theme-text-secondary)]">
        <div>{{ getSeriesMetaLabel(hoveredSeries) }}</div>
      </div>
    </div>
  </Teleport>

  <ViewerDialogWait v-if="pendingDialog" :state="pendingDialog.state.value"
    :title="pendingDialog === pacsDialog ? 'PACS' : locale === 'zh-CN' ? '设置' : 'settings'"
    @back="cancelDialogLoad" @retry="pendingDialog.load()" />
  <component v-if="SidebarSettingsDialog" :is="SidebarSettingsDialog"
    :is-open="isMenuOpen" :initial-section="settingsInitialSection" @close="closeMenu" />
  <component v-if="PacsBrowserDialog" :is="PacsBrowserDialog" :key="workspaceEpoch"
    :is-open="isPacsBrowserOpen" :loaded-series-list="seriesList" @close="closePacsBrowser" @series-loaded="emit('pacsSeriesLoaded', $event)" />
</template>

<style scoped>
.sidebar-shell {
  background: transparent !important;
  box-shadow: none !important;
  backdrop-filter: none;
}

.sidebar-shell--mac-window-controls {
  padding-top: 30px;
}

.sidebar-source-group {
  overflow: hidden;
  border: 1px solid var(--theme-border-soft);
  border-radius: 10px;
  background: color-mix(in srgb, var(--theme-surface-panel-solid) 88%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--theme-text-primary) 5%, transparent);
}

.sidebar-source-divider {
  height: 1px;
  margin: 0 14px;
  background: color-mix(in srgb, var(--theme-border-soft) 88%, transparent);
}

.sidebar-source-group :deep(.quick-actions-card),
.sidebar-source-group :deep(.pacs-entry-card) {
  border-width: 0 !important;
  border-radius: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
}

.sidebar-source-group :deep(.quick-actions-card) {
  padding: 9px !important;
}

.sidebar-source-group :deep(.pacs-entry-card) {
  padding: 9px !important;
}

.hover-series-thumbnail {
  display: grid;
  width: 46px;
  height: 46px;
  flex: 0 0 auto;
  place-items: center;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--theme-accent) 24%, transparent);
  border-radius: 16px;
  background: linear-gradient(180deg, rgba(2, 6, 12, 0.98), rgba(0, 0, 0, 1));
  color: color-mix(in srgb, var(--theme-text-primary) 78%, var(--theme-accent) 22%);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
}

.hover-series-thumbnail img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
</style>
