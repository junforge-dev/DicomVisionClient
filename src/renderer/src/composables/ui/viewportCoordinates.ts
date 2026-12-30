// The hover placeholder reserves the same row as a reading. It must also
// be removed when the next sample arrives or the pointer enters padding.
export function isEmptyCoordinateLine(line: string): boolean {
  return /^X:\s+Y:$/i.test(line.trim())
}

const coordinateLine = /^((?:Cursor\s+)?X:\s*(?:-?\d+|--)\s+Y:\s*(?:-?\d+|--))(\s+.+)?$/i

export function isCoordinateLine(line: string): boolean {
  return isEmptyCoordinateLine(line) || coordinateLine.test(line.trim())
}

// Keep the original string, including padding, for copying and desktop display.
// On a phone a complete layer reading can wrap below the coordinates.
export function coordinateGroups(line: string): string[] {
  const match = coordinateLine.exec(line)
  if (!match?.[2]) return [line]
  const [, axes, values] = match
  const pet = values.search(/\s+PET\s/i)
  return pet > 0 ? [axes, values.slice(0, pet), values.slice(pet)] : [axes, values]
}
