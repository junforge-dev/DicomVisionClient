import { defineComponent, h, type Component } from 'vue'
import { createWorkspacePaneLoader } from './workspacePaneLoader'
import ViewerPaneStatus from './ViewerPaneStatus.vue'
import ViewerDialogWait from './ViewerDialogWait.vue'
import { preparePaneAssets } from './preparePaneAssets'

type PaneView = Component & (new (...args: never[]) => { $props: object })

// Use for conditionally mounted dialogs only. A dismissed placeholder must
// call the same cancellation handler as the dialog, never a save callback.
export function lazyViewerDialog<T extends PaneView>(
  name: string, loader: () => Promise<{ default: T }>, dismiss: 'cancel' | 'close', mobile = false
) {
  return lazyViewerPane(name, loader, mobile, dismiss)
}

// Share only the loader, never a study's props or a mounted component. A
// failed attempt settles even if the user leaves without choosing Retry.
export function lazyViewerPane<T extends PaneView>(
  name: string, loader: () => Promise<{ default: T }>, mobile = false, dismiss?: 'cancel' | 'close'
) {
  const pane = createWorkspacePaneLoader(loader, () => preparePaneAssets(name))
  return defineComponent<InstanceType<T>['$props']>((_, { attrs, slots, emit }) => {
    if (dismiss) void pane.openDialog()
    else if (pane.state.value === 'idle') void pane.load()
    return () => {
      if (pane.component.value) return h(pane.component.value, attrs, slots)
      const progress = { mobile, state: pane.state.value, onRetry: pane.load }
      return dismiss
        ? h(ViewerDialogWait, { ...progress, onBack: () => emit(dismiss) })
        : h(ViewerPaneStatus, { ...progress, viewport: name.endsWith('Viewport') || name.endsWith('View') })
    }
  }, { name: name + 'Loader', inheritAttrs: false })
}
