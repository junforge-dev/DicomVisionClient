export interface LocalAiSessionAccess {
  backendOrigin: string
  capability: string
}

export interface LocalAiDesktopBridge {
  getSessionAccess(): Promise<LocalAiSessionAccess>
  configureEnvironment(): Promise<void>
}

export const LOCAL_AI_IPC = {
  access: 'viewer:local-ai-session-access',
  configure: 'viewer:local-ai-configure-environment'
} as const

// Reject URL normalization tricks, credentials, paths and non-loopback hosts.
export function isLocalAiOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      url.origin === value && !url.username && !url.password
  } catch { return false }
}
