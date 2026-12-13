/** Keep small modality values readable at the same precision as backend corner labels. */
export function formatWindowNumber(value: number): string {
  return Number(value.toPrecision(6)).toString()
}
