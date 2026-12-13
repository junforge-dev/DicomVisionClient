import { resolve } from 'node:path'
import { defineConfig } from 'vite'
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
        manualChunks: createRendererManualChunks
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
  plugins: createRendererPlugins()
})
