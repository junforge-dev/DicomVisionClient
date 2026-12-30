<script setup lang="ts">
import { onMounted } from 'vue'
import { VApp, VMain } from 'vuetify/components'
import MobileWorkspaceShell from './MobileWorkspaceShell.vue'
import { registerPwaServiceWorker } from '../../platform/pwaInstall'
import { useViewerWorkspace } from '../../composables/workspace/core/useViewerWorkspace'
import { useUiPreferences } from '../../composables/ui/useUiPreferences'

const { themeId } = useUiPreferences()
// Share one transport. Each workspace owns its picker, previews, tools and history.
const viewer = useViewerWorkspace()

// Mobile has no custom install button. Leave installation to the browser.
onMounted(() => {
  void registerPwaServiceWorker()
})
</script>

<template>
  <VApp :theme="themeId" class="mobile-workspace-app bg-transparent text-[var(--theme-text-primary)]">
    <VMain class="h-[100dvh] overflow-hidden bg-transparent">
      <MobileWorkspaceShell :key="viewer.workspaceEpoch.value" :viewer="viewer" />
    </VMain>
  </VApp>
</template>

<style scoped>
.mobile-workspace-app {
  min-height: 100dvh;
  overscroll-behavior: none;
  touch-action: none;
}

/* A smaller text field triggers Safari's automatic zoom, hiding the controls
   below the image even after the keyboard closes. */
.mobile-workspace-app :deep([data-annotation-ui-root] input) {
  min-width: 0;
  flex: 1;
  font-size: 16px;
}
</style>
