import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { viewerPaneAssets } from './vite.viewer-assets'
import {
  createRendererManualChunks,
  createRendererPlugins,
  rendererDefine,
  rendererInput,
  rendererResolveAlias,
  resolveRendererModulePreloadDependencies
} from './vite.renderer.shared'

const e2eRoot = process.env.DICOM_VISION_E2E_FIXTURE_ROOT

export default defineConfig({
  root: 'src/renderer',
  envDir: resolve(__dirname),
  ...(e2eRoot ? { cacheDir: resolve(e2eRoot, 'vite-cache') } : {}),
  build: {
    outDir: '../../dist-web',
    emptyOutDir: true,
    modulePreload: {
      resolveDependencies: resolveRendererModulePreloadDependencies
    },
    rollupOptions: {
      input: rendererInput,
      output: {
        manualChunks(id, { getModuleInfo }) {
          // Keep the theme with both shells. Bundle dialog controls only if Rollup
          // kept them, so importing the Vuetify barrel adds no unused styles.
          const path = id.replace(/\\/g, '/')
          if (path.endsWith('/src/renderer/src/plugins/vuetify.ts')) return 'vuetify'
          const group = createRendererManualChunks(id)
          if (group !== 'vuetify') return group

          const info = getModuleInfo(id)
          // Utilities which import a control must stay with it to avoid a cycle.
          if (/\/lib\/(util|composables)\//.test(path) &&
              !info?.importedIds.some(dep => dep.includes('/components/'))) return 'vuetify'
          if (info?.isIncluded && /\/components\/V(?!App\/|Main\/)/.test(path)) {
            return 'vuetify-controls'
          }
          return undefined
        }
      }
    }
  },
  publicDir: 'public',
  server: {
    allowedHosts: true,
    ...(e2eRoot ? { hmr: false, watch: null } : {})
  },
  preview: {
    allowedHosts: true
  },
  resolve: {
    alias: rendererResolveAlias
  },
  define: rendererDefine,
  plugins: [...createRendererPlugins(), viewerPaneAssets()]
})
