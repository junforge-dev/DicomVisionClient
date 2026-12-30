import type { PacsAuthType, PacsDicomwebProfile, PacsProfilePreset } from '../ui/useUiPreferences'

export const PACS_PROFILE_LIMIT = 12

interface PacsPresetConnectionDefaults {
  name: string
  baseUrl: string
  qidoPath: string
  wadoPath: string
  dimsePort: number
  calledAeTitle: string
}

const PACS_PRESET_DEFAULTS: Record<PacsProfilePreset, PacsPresetConnectionDefaults> = {
  orthanc: {
    name: 'Orthanc',
    baseUrl: 'http://127.0.0.1:8042',
    qidoPath: '/dicom-web',
    wadoPath: '/dicom-web',
    dimsePort: 4242,
    calledAeTitle: 'ORTHANC'
  },
  dcm4chee: {
    name: 'dcm4chee',
    baseUrl: 'http://127.0.0.1:8080',
    qidoPath: '/dcm4chee-arc/aets/DCM4CHEE/rs',
    wadoPath: '/dcm4chee-arc/aets/DCM4CHEE/rs',
    dimsePort: 11112,
    calledAeTitle: 'DCM4CHEE'
  },
  custom: {
    name: 'Custom',
    baseUrl: 'http://127.0.0.1',
    qidoPath: '/dicom-web',
    wadoPath: '/dicom-web',
    dimsePort: 104,
    calledAeTitle: 'ANY-SCP'
  }
}

function createProfileId(): string {
  return `pacs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

export function pacsProfilePresetConnectionPatch(
  preset: PacsProfilePreset
): Pick<PacsDicomwebProfile, 'baseUrl' | 'qidoPath' | 'wadoPath' | 'host' | 'port' | 'calledAeTitle'> {
  const defaults = PACS_PRESET_DEFAULTS[preset]
  return {
    baseUrl: defaults.baseUrl,
    qidoPath: defaults.qidoPath,
    wadoPath: defaults.wadoPath,
    host: '127.0.0.1',
    port: defaults.dimsePort,
    calledAeTitle: defaults.calledAeTitle
  }
}

export function createPacsProfile(preset: PacsProfilePreset = 'custom', isZh = false): PacsDicomwebProfile {
  const defaults = PACS_PRESET_DEFAULTS[preset]
  return {
    id: createProfileId(),
    name: preset === 'custom' ? (isZh ? '新 PACS 配置' : 'New PACS Profile') : `${defaults.name} DICOMweb`,
    enabled: true,
    protocol: 'dicomweb',
    preset,
    ...pacsProfilePresetConnectionPatch(preset),
    authType: 'none',
    username: '',
    password: '',
    bearerToken: '',
    clientAeTitle: 'DICOMVISION',
    queryModel: 'study-root',
    timeoutSeconds: 8
  }
}

function dicomwebOrigin(raw: string): string | null {
  if (!/^https?:\/\/[^/]/i.test(raw) || /[?#\\\s]/.test(raw)) return null
  try {
    const url = new URL(raw)
    return url.username || url.password ? null : url.origin
  } catch {
    return null
  }
}

function validServicePath(path: string, origin: string | null): boolean {
  if (!path || /[?#\\\s]/.test(path) || path.startsWith('//') || /^\/[a-z][a-z0-9.+-]*:\/\//i.test(path)) return false
  if (/^[a-z][a-z0-9.+-]*:/i.test(path)) return Boolean(origin && dicomwebOrigin(path) === origin)
  return true
}

function validDimseHost(host: string): boolean {
  return Boolean(host && !/[@?#/\\\s]/.test(host))
}

function validPacsEndpoint(profile: PacsDicomwebProfile): boolean {
  if (profile.protocol === 'dimse') return validDimseHost(profile.host)
  const origin = dicomwebOrigin(profile.baseUrl)
  return Boolean(origin && validServicePath(profile.qidoPath, origin) && validServicePath(profile.wadoPath, origin))
}

// Never reuse a credential after changing the identity or destination it was entered for.
export function patchPacsProfile(profile: PacsDicomwebProfile, patch: Partial<PacsDicomwebProfile>): PacsDicomwebProfile {
  const next = { ...profile, ...patch }
  const fields = ['baseUrl', 'qidoPath', 'wadoPath', 'protocol', 'preset', 'authType', 'username'] as const
  const changed = fields.some(key => profile[key] !== next[key])
  if (changed || next.protocol !== 'dicomweb' || next.authType !== 'basic' || next.password ||
      !next.username?.trim() || next.enabled !== profile.enabled) delete next.allowEmptyPassword
  if (changed || next.protocol !== 'dicomweb' || next.authType !== 'basic') next.password = ''
  if (changed || next.protocol !== 'dicomweb' || next.authType !== 'bearer') next.bearerToken = ''
  return next
}

// Apply the same boundary on first load so old inline credentials never reach an address field.
export function safePacsEndpoints(profile: PacsDicomwebProfile) {
  const origin = dicomwebOrigin(profile.baseUrl)
  return {
    enabled: profile.enabled && validPacsEndpoint(profile),
    baseUrl: origin ? profile.baseUrl : '',
    qidoPath: validServicePath(profile.qidoPath, origin) ? profile.qidoPath : '',
    wadoPath: validServicePath(profile.wadoPath, origin) ? profile.wadoPath : '',
    host: validDimseHost(profile.host) ? profile.host : ''
  }
}

export function pacsProfileForStorage(profile: PacsDicomwebProfile): PacsDicomwebProfile {
  const saved = { ...profile, ...safePacsEndpoints(profile), password: '', bearerToken: '' }
  delete saved.allowEmptyPassword
  return saved
}

export function pacsProfileIssue(profile: PacsDicomwebProfile, isZh: boolean): string {
  if (!validPacsEndpoint(profile)) {
    return isZh
      ? '请检查 PACS 地址。仅可使用同源服务路径，不得包含账号、密码、查询参数或片段。无效地址不会保存。'
      : 'Check the PACS address. Use same-origin service paths without credentials, queries or fragments. Invalid addresses are not saved.'
  }
  if (profile.protocol === 'dicomweb') {
    if (profile.authType === 'basic' && (!profile.username.trim() || (!profile.password && !profile.allowEmptyPassword))) {
      return isZh
        ? '请在 PACS 设置中填写用户名和密码。若此账号不需要密码，请在本次会话中明确选择空密码。'
        : 'Enter the username and password in PACS settings. If this account has no password, confirm that for this session.'
    }
    if (profile.authType === 'bearer' && !profile.bearerToken.trim()) {
      return isZh ? '请在 PACS 设置中填写本次会话的访问令牌。' : 'Enter an access token for this session in PACS settings.'
    }
  }
  return ''
}

export function pacsSessionNote(isZh: boolean): string {
  return isZh
    ? '密码和令牌仅在本次会话中使用。刷新、重新打开或更换地址后请重新输入。'
    : 'Passwords and tokens are used only for this session. Re-enter them after reloading, reopening or changing the address.'
}

export function pacsProfileEndpoint(profile: PacsDicomwebProfile): string {
  if (!validPacsEndpoint(profile)) return '—'
  if (profile.protocol === 'dimse') {
    return `${profile.host}:${profile.port} ${profile.clientAeTitle}->${profile.calledAeTitle}`
  }
  if (/^https?:\/\//i.test(profile.qidoPath)) return profile.qidoPath
  return `${profile.baseUrl.replace(/\/+$/, '')}/${profile.qidoPath.replace(/^\/+/, '')}`
}

export function pacsPresetLabel(value: PacsProfilePreset, isZh = false): string {
  if (value === 'orthanc') return 'Orthanc'
  if (value === 'dcm4chee') return 'dcm4chee'
  return isZh ? '自定义' : 'Custom'
}

export function pacsAuthLabel(value: PacsAuthType, isZh = false): string {
  if (value === 'basic') return 'Basic'
  if (value === 'bearer') return 'Bearer'
  return isZh ? '无认证' : 'None'
}
