// Controls visibility only. The API independently enforces WEB_PACS_ENABLED.
export function showPacsEntry(desktop: boolean, configured: string | undefined): boolean {
  return desktop || configured === undefined || /^(1|true|on|yes|y|t)$/i.test(configured.trim())
}

export const pacsAvailable = showPacsEntry(
  typeof window !== 'undefined' && Boolean(window.viewerApi),
  import.meta.env.VITE_WEB_PACS_ENABLED
)
