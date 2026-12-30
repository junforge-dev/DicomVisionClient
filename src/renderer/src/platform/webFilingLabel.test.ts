import { describe, expect, it } from 'vitest'
import { webFilingLabel } from './webFilingLabel'

describe('site-specific Web footer', () => {
  it('keeps the existing full label on the published preview', () => {
    for (const host of ['dicom.zhaolin.online', 'DICOM.Zhaolin.Online.']) {
      expect(webFilingLabel(host, '')).toBe('皖ICP备2026017376号')
    }
  })

  it.each(['', 'localhost', '127.0.0.1', 'dicom.zhaolin.online.example', 'viewer.test'])(
    'does not copy the public label to %s',
    host => {
      expect(webFilingLabel(host, '  ')).toBe('')
    }
  )

  it('uses explicit text when building for a different deployment', () => {
    expect(webFilingLabel('viewer.test', '  Example site ')).toBe('Example site')
  })
})
