import { ref, watch } from 'vue'
import { createWorkspacePaneLoader } from './workspacePaneLoader'
import { preparePaneAssets } from './preparePaneAssets'

// Open on first use, then keep the resolved dialog alive while it is hidden.
// Closing PACS during a download must not lose the result or submit it twice.
export function useViewerDialog<T>(name: string, loader: () => Promise<{ default: T }>) {
  const open = ref(false)
  const pane = createWorkspacePaneLoader(loader, () => preparePaneAssets(name))
  watch(open, visible => { if (visible) void pane.openDialog() }, { flush: 'sync' })
  return { ...pane, open }
}
