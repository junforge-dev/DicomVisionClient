// A public site's registration is specific to that deployment.
export function webFilingLabel(
  hostname = typeof window === 'undefined' ? '' : window.location.hostname,
  configured = import.meta.env.VITE_WEB_ICP_LABEL
): string {
  const custom = configured?.trim()
  if (custom) return custom
  return hostname.toLowerCase().replace(/\.$/, '') === 'dicom.zhaolin.online' ? '皖ICP备2026017376号' : ''
}
