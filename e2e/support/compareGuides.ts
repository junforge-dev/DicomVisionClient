import { expect, type Page } from '@playwright/test'

/** Check actual painted text, excluding the clipped parts of ellipsized lines. */
export async function expectClearCompareGuides(page: Page): Promise<void> {
  const scales = page.locator('.compare-stack-pane__body [data-png-scale]')
  await expect(scales).toHaveCount(2)
  const geometry = await scales.evaluateAll(elements => elements.map(scale => {
    const pane = scale.parentElement!
    const bounds = pane.getBoundingClientRect()
    const marks = Array.from(scale.querySelectorAll('[data-png-scale-mark]'))
    const title = scale.querySelector('[data-png-scale-label]')!
    const label = (element: Element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const text = range.getBoundingClientRect()
      const clip = element.getBoundingClientRect()
      return {
        left: Math.max(text.left, clip.left), right: Math.min(text.right, clip.right),
        top: Math.max(text.top, clip.top), bottom: Math.min(text.bottom, clip.bottom)
      }
    }
    const parts = [...marks.map(mark => mark.getBoundingClientRect()), label(title)]
    const words = Array.from(pane.querySelectorAll('.viewer-orientation-label, .viewer-corner-line'))
    const overlaps = words.filter(word => {
      const text = label(word)
      return parts.some(p => Math.min(p.right, text.right) > Math.max(p.left, text.left) &&
        Math.min(p.bottom, text.bottom) > Math.max(p.top, text.top))
    }).map(node => node.textContent?.trim())
    return {
      width: bounds.width, length: parts[0].right - parts[0].left, marks: marks.length,
      title: title.textContent?.trim(), words: words.map(word => word.textContent?.trim() ?? ''),
      inside: parts.every(p => p.top >= bounds.top && p.bottom <= bounds.bottom &&
        p.left >= bounds.left && p.right <= bounds.right && p.right > p.left && p.bottom > p.top),
      overlaps
    }
  }))
  for (const pane of geometry) {
    expect(pane.words.some(text => /^W:/.test(text))).toBe(true)
    expect(pane.words.some(text => /^Rot:/.test(text))).toBe(true)
    expect(pane.title).toMatch(/^[0-9.]+ (?:cm|mm)$/)
    expect(pane.marks).toBe(12)
    expect(pane.length).toBeGreaterThan(8)
    expect(pane.inside).toBe(true)
  }
  expect(geometry.map(pane => pane.overlaps)).toEqual([[], []])
}
