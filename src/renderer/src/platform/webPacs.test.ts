import { describe, expect, it } from 'vitest'
import { showPacsEntry } from './webPacs'

describe('PACS controls on the web and in the desktop shell', () => {
  it('keeps existing standalone clients and desktop imports available', () => {
    expect(showPacsEntry(false, undefined)).toBe(true)
    expect(showPacsEntry(true, 'false')).toBe(true)
    expect(showPacsEntry(true, '0')).toBe(true)
  })

  it('matches the explicit deployment setting on both web layouts', () => {
    for (const value of ['true', 'TRUE', '1', 'on', 'yes']) expect(showPacsEntry(false, value)).toBe(true)
    for (const value of ['0', 'false', 'OFF', 'no', 'invalid']) expect(showPacsEntry(false, value)).toBe(false)
  })
})
