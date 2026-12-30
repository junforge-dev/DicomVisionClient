/** The shortest decimal that round-trips to this WW or WL. */
export function formatWindowNumber(value: number): string {
  return String(value)
}

export function formatPetWindowNumber(value: number): string {
  return Number(value.toPrecision(6)).toString()
}

/** Only recognize scalar corner captions. Preserve VOI LUT, PET ranges and custom text. */
export function windowLabelParts(line: string, values?: WindowValues): [string, string, string] | null {
  const match = /^(W:\s*|WW\s+)(\S+)(\s+)(L:\s*|WL\s+)(\S+)$/.exec(line)
  if (!match || !readWindowValues(match[2], match[5])) return null
  const width = values ? formatWindowNumber(values.ww) : match[2]
  const level = values ? formatWindowNumber(values.wl) : match[5]
  return [match[1] + width, match[3], match[4] + level]
}

/** Preserve the usual short labels unless rounding hides the difference between
 * the endpoints or turns a small, nonzero limit into a displayed zero. */
export function formatWindowBounds(
  low: number,
  high: number,
  format: (value: number) => string = (value) => value.toFixed(2)
): [string, string] {
  const start = format(low)
  const end = format(high)
  if (!(Number.isFinite(low) && Number.isFinite(high) && low < high)) return [start, end]
  const a = Number(start)
  const b = Number(end)
  if (a < b && (a !== 0 || low === 0) && (b !== 0 || high === 0)) return [start, end]

  // Reconstructing the endpoints from WW and WL can introduce insignificant
  // trailing digits. Keep more only if their omission would merge both values.
  const precise = (value: number, normal: string) =>
    value === 0 ? normal : Number(value.toPrecision(12)).toString()
  const first = precise(low, start)
  const last = precise(high, end)
  return Number(first) < Number(last) ? [first, last] : [String(low), String(high)]
}

export interface WindowValues {
  ww: number
  wl: number
}

// Preferences may contain decimal strings. A blank level does not mean zero,
// and parseFloat would accept a numeric prefix of a malformed value.
export function readWindowNumber(input: unknown): number | null {
  if (typeof input === 'number') return Number.isFinite(input) ? input : null
  if (typeof input !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(input.trim())) return null
  const value = Number(input)
  return Number.isFinite(value) ? value : null
}

export function hasValidWindow<T extends { ww: number | null; wl: number | null }>(value: T): value is T & WindowValues {
  return value.ww !== null && value.ww > 0 && Number.isFinite(value.ww) && Number.isFinite(value.wl)
}

export function readWindowValues(ww: unknown, wl: unknown): WindowValues | null {
  const value = { ww: readWindowNumber(ww), wl: readWindowNumber(wl) }
  return hasValidWindow(value) ? value : null
}

export function parseWindowPresetValue(value: string | null | undefined): WindowValues | null {
  const [ww, wl, extra] = (value ?? '').split('|')
  return extra === undefined ? readWindowValues(ww, wl) : null
}
