/** Identify just the toast produced by a load. Drop its path along with the toast. */
export function createDicomLoadNotices(active: Readonly<{ value: object | null }>, dismiss: () => void) {
  const sources = new WeakMap<object, string>()
  function owns(source: string): boolean {
    return active.value != null && sources.get(active.value) === source
  }
  return {
    owns,
    mark(source: string) {
      if (active.value) sources.set(active.value, source)
    },
    clear(source: string) {
      if (owns(source)) dismiss()
    }
  }
}
