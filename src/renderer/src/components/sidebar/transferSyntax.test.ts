import { describe, expect, it } from 'vitest'
import { formatTransferSyntaxes, compressionWarning } from './transferSyntax'

describe('HTJ2K in PACS and imported series', () => {
  const prefix = '1.2.840.10008.1.2.4.'
  it('identifies lossless and RPCL transfer syntaxes in both languages', () => {
    expect(formatTransferSyntaxes([prefix + '201'], true)).toBe('HTJ2K · 无损')
    expect(formatTransferSyntaxes([prefix + '202'], false)).toBe('HTJ2K RPCL · lossless')
  })

  it('never describes the unrestricted syntax as lossless or necessarily lossy', () => {
    expect(formatTransferSyntaxes([prefix + '203'], true)).toBe('HTJ2K · 可能有损')
    expect(formatTransferSyntaxes([prefix + '203'], false)).toBe('HTJ2K · possibly lossy')
    expect(compressionWarning('htj2k-lossy-possible', true)?.detail).toContain('压缩历史')
    expect(compressionWarning('htj2k-lossy-possible', false)?.title).toContain('may')
  })

  it('distinguishes recorded lossy compression from an unrestricted syntax', () => {
    expect(compressionWarning('lossy-compression-history', true)?.title).toBe('已记录有损压缩')
    expect(compressionWarning('lossy-compression-history', false)?.detail).toContain('(0028,2110)')
  })

  it('retains mixed and unknown UIDs with no accidental prefix match', () => {
    expect(formatTransferSyntaxes([prefix + '2030', prefix + '202'], true))
      .toBe(prefix + '2030, HTJ2K RPCL · 无损')
    expect(formatTransferSyntaxes([], true)).toBe('')
    expect(formatTransferSyntaxes(undefined, false)).toBe('')
    expect(compressionWarning('compressed-transfer-syntax', true)).toBeUndefined()
  })
})
