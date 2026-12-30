import { inject, onScopeDispose, provide, type InjectionKey } from 'vue'

type Handoff = (contacts: ReadonlyMap<number, unknown>) => void
const DRAWING_HANDOFF: InjectionKey<Set<Handoff>> = Symbol('drawing-handoff')

// One mobile viewport may own several stages. The second finger can land
// on a different pane, so let the stage holding the first contact release it.
export function provideDrawingHandoff(): Handoff {
  const stages = new Set<Handoff>()
  provide(DRAWING_HANDOFF, stages)
  return contacts => stages.forEach(release => release(contacts))
}

export function onDrawingHandoff(release: Handoff): void {
  const stages = inject(DRAWING_HANDOFF, null)
  if (!stages) return
  stages.add(release)
  onScopeDispose(() => stages.delete(release))
}
