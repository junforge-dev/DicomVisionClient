import { describe, expect, it } from 'vitest'
import { resolveShellKind, rewritePathForMobileShell } from './shellSelection'

describe('shellSelection', () => {
  it('forces the mobile shell for the /m route', () => {
    expect(resolveShellKind({ pathname: '/m', viewportWidth: 1280 })).toBe('mobile')
    expect(resolveShellKind({ pathname: '/m/study', viewportWidth: 1280 })).toBe('mobile')
  })

  it('forces the mobile shell for mobile hostnames', () => {
    expect(resolveShellKind({ hostname: 'm.example.com', pathname: '/', viewportWidth: 1280 })).toBe('mobile')
    expect(resolveShellKind({ hostname: 'mobile.example.com', pathname: '/', viewportWidth: 1280 })).toBe('mobile')
  })

  it('keeps desktop runtime on the desktop shell', () => {
    expect(resolveShellKind({
      hasDesktopRuntime: true,
      hostname: 'm.example.com',
      pathname: '/m',
      viewportWidth: 390,
      maxTouchPoints: 5
    })).toBe('desktop')
  })

  it('keeps a wide non-touch browser on the desktop shell', () => {
    expect(resolveShellKind({ pathname: '/', viewportWidth: 1280, hasCoarsePointer: false, maxTouchPoints: 0 })).toBe('desktop')
  })

  it('auto-selects mobile for narrow touch browsers', () => {
    expect(resolveShellKind({ pathname: '/', viewportWidth: 390, hasCoarsePointer: true, maxTouchPoints: 5 })).toBe('mobile')
  })

  it.each([
    [844, 390, 390],
    [932, 430, 430],
    [915, 412, 412],
    [844, 332, 390],
    [956, 440, 440]
  ])('opens a %i x %i landscape phone at the home-screen start URL', (viewportWidth, viewportHeight, screenShortEdge) => {
    const phone = { pathname: '/', viewportWidth, viewportHeight, screenShortEdge }
    expect(resolveShellKind({ ...phone, hasCoarsePointer: true, maxTouchPoints: 0 })).toBe('mobile')
    expect(resolveShellKind({ ...phone, hasCoarsePointer: false, maxTouchPoints: 1 })).toBe('mobile')
    expect(resolveShellKind({ ...phone, hasCoarsePointer: false, maxTouchPoints: 0 })).toBe('desktop')
    expect(resolveShellKind({ ...phone, hasCoarsePointer: true, hasDesktopRuntime: true })).toBe('desktop')
  })

  it('keeps wide tablets and cropped touch windows in their existing shell', () => {
    for (const [viewportWidth, viewportHeight, screenShortEdge] of [
      [1180, 820, 820], [1024, 768, 768], [1024, 390, 768], [844, 390, 900],
      [932, 430, 0], [932, 430, Number.NaN], [932, 0, 390], [932, 650, 390]
    ]) {
      expect(resolveShellKind({ pathname: '/', viewportWidth, viewportHeight, screenShortEdge, maxTouchPoints: 5 })).toBe('desktop')
    }
    expect(resolveShellKind({ pathname: '/', viewportWidth: 932, viewportHeight: 430, maxTouchPoints: 5 })).toBe('desktop')
    expect(resolveShellKind({ pathname: '/', viewportWidth: 820, viewportHeight: 1180, maxTouchPoints: 5 })).toBe('mobile')
  })

  it('rewrites automatic mobile entry to /m while preserving query and hash', () => {
    expect(rewritePathForMobileShell('/', '?case=demo', '#view')).toBe('/m?case=demo#view')
  })
})
