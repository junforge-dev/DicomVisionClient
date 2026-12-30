export interface LocalAiSessionAccess {
  backendOrigin: string
  capability: string
}

export type ManagedTool = 'totalseg' | 'radiomics' | 'nodules'

export function isManagedTool(value: unknown): value is ManagedTool {
  return value === 'totalseg' || value === 'radiomics' || value === 'nodules'
}

const installStages = ['bootstrap', 'python', 'environment', 'dependencies', 'dependencies-mirror',
  'model-nodules', 'model-297', 'pyradiomics', 'verification', 'repair', 'unpacking', 'download-mirror'] as const
export type ManagedInstallStage = typeof installStages[number]
export interface ManagedInstallProgress { stage: ManagedInstallStage; received?: number; total?: number }

export function parseInstallProgress(input: unknown): ManagedInstallProgress | null {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, 'stage') ||
      Object.keys(input).some(key => key !== 'stage' && key !== 'received' && key !== 'total')) return null
  const record = input as Record<string, unknown>
  const stage = installStages.find(value => value === record.stage)
  if (!stage) return null
  const progress: ManagedInstallProgress = {stage}
  for (const key of ['received', 'total'] as const) {
    if (!Object.hasOwn(record, key)) continue
    const n = record[key]
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return null
    progress[key] = n
  }
  return progress.received !== undefined && progress.total !== undefined && progress.received > progress.total ? null : progress
}

export interface LocalAiDesktopBridge {
  getSessionAccess(): Promise<LocalAiSessionAccess>
  configureEnvironment(): Promise<boolean | void>
  configureRadiomics?(): Promise<boolean>
  installTotalSeg?(): Promise<boolean>
  installRadiomics?(): Promise<boolean>
  installNodules?(): Promise<boolean>
  installWithProgress?(tool: ManagedTool, onProgress: (progress: ManagedInstallProgress) => void): Promise<boolean>
  cancelManagedInstall?(tool?: ManagedTool): Promise<void>
}

export const LOCAL_AI_IPC = {
  access: 'viewer:local-ai-session-access',
  configure: 'viewer:local-ai-configure-environment',
  radiomics: 'viewer:local-ai-configure-radiomics',
  installTotalSeg: 'viewer:local-ai-install-totalseg',
  installRadiomics: 'viewer:local-ai-install-radiomics',
  installNodules: 'viewer:local-ai-install-nodules',
  installWithProgress: 'viewer:local-ai-install-with-progress',
  progress: 'viewer:local-ai-install-progress',
  cancelInstall: 'viewer:local-ai-cancel-radiomics-install'
} as const

declare global {
  interface Window { readonly localAi?: LocalAiDesktopBridge }
}

// Reject URL normalization tricks, credentials, paths and non-loopback hosts.
export function isLocalAiOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      url.origin === value && !url.username && !url.password
  } catch { return false }
}
