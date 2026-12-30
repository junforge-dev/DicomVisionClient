export type ShellKind = 'desktop' | 'mobile'

export interface ShellSelectionInput {
  hasDesktopRuntime?: boolean
  hasCoarsePointer?: boolean
  hostname?: string
  maxTouchPoints?: number
  pathname?: string
  viewportWidth?: number
  viewportHeight?: number
  screenShortEdge?: number
}

const MOBILE_ROUTE_PATTERN = /^\/m(?:\/|$)/i
const MOBILE_HOST_PATTERN = /^(m|mobile)\./i
const MOBILE_WIDTH_MAX = 820
// Matches the compact landscape layout in MobileWorkspaceShell.vue.
const LANDSCAPE_PHONE_HEIGHT_MAX = 520

export function isMobileRoute(pathname: string | undefined): boolean {
  return MOBILE_ROUTE_PATTERN.test(pathname ?? '')
}

export function isMobileHostname(hostname: string | undefined): boolean {
  return MOBILE_HOST_PATTERN.test(hostname ?? '')
}

export function shouldAutoUseMobileShell(input: ShellSelectionInput): boolean {
  if (input.hasDesktopRuntime) {
    return false
  }

  const width = Number(input.viewportWidth)
  const touch = input.hasCoarsePointer === true || Number(input.maxTouchPoints) > 0
  if (!touch || !Number.isFinite(width) || width <= 0) return false
  if (width <= MOBILE_WIDTH_MAX) return true

  // A home-screen launch starts at '/' even when a phone is already rotated.
  // A short window alone can also be a tablet with its keyboard open.
  const height = Number(input.viewportHeight)
  const shortEdge = Number(input.screenShortEdge)
  return height > 0 && height <= LANDSCAPE_PHONE_HEIGHT_MAX &&
    shortEdge > 0 && shortEdge <= LANDSCAPE_PHONE_HEIGHT_MAX
}

export function resolveShellKind(input: ShellSelectionInput): ShellKind {
  if (input.hasDesktopRuntime) {
    return 'desktop'
  }
  if (isMobileRoute(input.pathname) || isMobileHostname(input.hostname)) {
    return 'mobile'
  }
  return shouldAutoUseMobileShell(input) ? 'mobile' : 'desktop'
}

export function rewritePathForMobileShell(pathname: string, search = '', hash = ''): string {
  if (isMobileRoute(pathname)) {
    return `${pathname}${search}${hash}`
  }
  return `/m${search}${hash}`
}
