// Only the rendered text participates in collision detection. Row keys remain
// private lookup keys, never part of the title or the user's selection.
export function listTitles<T>(
  rows: readonly T[],
  key: (row: T) => string,
  title: (row: T) => string,
  details: (row: T) => string,
  kind?: string
): Map<string, string> {
  const totals = new Map<string, number>()
  const entries = rows.map(row => {
    const text = title(row)
    const signature = JSON.stringify([text, details(row)].map(part => part.normalize().trim().replace(/\s+/g, ' ')))
    totals.set(signature, (totals.get(signature) ?? 0) + 1)
    return { id: key(row), text, signature }
  })
  return new Map(entries.map(({ id, text, signature }, index) => {
    if (totals.get(signature) === 1) return [id, text]
    const prefix = kind ? `${kind} ${index + 1} ·` : `[${index + 1}]`
    return [id, `${prefix} ${text}`]
  }))
}
