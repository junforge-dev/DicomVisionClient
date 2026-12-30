import type { Plugin } from 'vite'

// Inspect Rollup's final static graph. Embedded names track content hashes and
// stay in sync with the exact index.html being served, including during upgrades.
export function viewerPaneAssets(): Plugin {
  return {
    name: 'viewer-pane-assets',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        if (!bundle) return
        function resources(file: string, seen = new Set<string>()): Set<string> {
          const chunk = bundle?.[file]
          if (chunk?.type !== 'chunk' || seen.has(file)) return seen
          seen.add(file)
          for (const dep of chunk.imports) resources(dep, seen)
          for (const css of chunk.viteMetadata?.importedCss ?? []) seen.add(css)
          return seen
        }
        const files: string[] = []
        const panes: Record<string, number[]> = {}
        // Only shells and tool hosts import recoverable views. Exclude the
        // modules the host must already have executed to request the view.
        const hosts = [
          '/apps/mobile/MobileWorkspaceShell.vue', '/src/renderer/src/WorkspaceApp.vue',
          '/components/SidebarPanel.vue', '/components/workspace/ViewerWorkspace.vue',
          '/components/workspace/asyncWorkspaceViews.ts'
        ]
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== 'chunk' || !chunk.moduleIds.some(id =>
            hosts.some(host => id.replaceAll('\\', '/').endsWith(host)))) continue
          const initial = resources(chunk.fileName)
          for (const name of chunk.dynamicImports) {
            const pane = bundle[name]
            // Rollup can emit a shared Vue chunk without a facade module.
            if (pane?.type !== 'chunk' || !pane.moduleIds.some(id =>
              id.replaceAll('\\', '/').split('?')[0]?.endsWith('/' + pane.name + '.vue'))) continue
            const needed = [...resources(name)].filter(file => !initial.has(file))
            const indices = needed.map(file => {
              if (!files.includes(file)) files.push(file)
              return files.indexOf(file)
            })
            panes[pane.name] = [...new Set([...(panes[pane.name] ?? []), ...indices])]
          }
        }
        if (!files.length) return
        return [{
          tag: 'meta',
          attrs: {
            name: 'viewer-pane-assets',
            content: JSON.stringify({ files, panes })
          }
        }]
      }
    }
  }
}
