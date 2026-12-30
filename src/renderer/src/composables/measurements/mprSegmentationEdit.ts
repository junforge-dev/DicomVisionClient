/**
 * Browsers can omit change when a number is retyped unchanged or a slider
 * returns to its initial position. Send one final edit on blur or release.
 * Do not carry an interrupted edit over to another view, region or unit.
 */
export function createSegmentationNumberReader() {
  type Edit = { owner: string; initial: number; released?: number }
  const edits = new WeakMap<HTMLInputElement, Edit>()
  return (event: Event, current: number, owner: string, upper?: number): number | null => {
    const input = event.currentTarget as HTMLInputElement
    let edit = edits.get(input)
    const value = input.valueAsNumber
    // An incomplete negative lower bound (e.g. "-1" before "-150") must
    // stay editable. The whole-HU slider cap is not the numeric entry cap.
    const bounded = input.type === 'number' && upper !== undefined
    const invalid = bounded && Number.isFinite(value) && (value < Number(input.min) || value >= upper)
    if (invalid && event.type === 'input') input.setAttribute('aria-invalid', 'true')
    else if (bounded) input.removeAttribute('aria-invalid')
    if (edit && edit.owner !== owner) {
      edits.delete(input)
      if (event.type !== 'input') {
        input.valueAsNumber = current
        return null
      }
      edit = undefined
    }
    if (edit?.released !== undefined) {
      edits.delete(input)
      if (event.type === 'change' && value === edit.released) return null
      edit = undefined
    }
    if (event.type === 'input') {
      if (invalid || !Number.isFinite(value) || (!edit && value === current)) return null
      if (!edit) edits.set(input, { owner, initial: current })
      return value
    }
    edits.delete(input)
    if (invalid || !Number.isFinite(value)) {
      input.valueAsNumber = edit?.initial ?? current
      return edit?.initial ?? null
    }
    if (!edit && (event.type !== 'change' || value === current)) return null
    if (event.type === 'pointerup' || event.type === 'pointercancel') {
      edits.set(input, { owner, initial: value, released: value })
    }
    return value
  }
}
