import type {
  PacsDicomwebProfile as ApiPacsDicomwebProfile,
  PacsDimseProfile as ApiPacsDimseProfile
} from '@shared/generated/backendApi'
import { pacsProfileIssue } from './pacsProfileUtils'
import type { PacsDicomwebProfile as UiPacsDicomwebProfile } from '../ui/useUiPreferences'

export function toApiPacsDicomwebProfile(profile: UiPacsDicomwebProfile): ApiPacsDicomwebProfile {
  if (profile.protocol !== 'dicomweb' || pacsProfileIssue(profile, false)) throw new Error('Invalid DICOMweb profile')
  return {
    id: profile.id,
    name: profile.name,
    baseUrl: profile.baseUrl,
    qidoPath: profile.qidoPath,
    wadoPath: profile.wadoPath,
    authType: profile.authType,
    username: profile.authType === 'basic' ? profile.username : null,
    password: profile.authType === 'basic' ? profile.password : null,
    bearerToken: profile.authType === 'bearer' ? profile.bearerToken : null,
    timeoutSeconds: profile.timeoutSeconds,
    preset: profile.preset
  }
}

export function toApiPacsDimseProfile(profile: UiPacsDicomwebProfile): ApiPacsDimseProfile {
  if (profile.protocol !== 'dimse' || pacsProfileIssue(profile, false)) throw new Error('Invalid DIMSE profile')
  return {
    id: profile.id,
    name: profile.name,
    host: profile.host,
    port: profile.port,
    calledAeTitle: profile.calledAeTitle,
    clientAeTitle: profile.clientAeTitle,
    queryModel: profile.queryModel,
    timeoutSeconds: profile.timeoutSeconds
  }
}

export async function testPacsConnection(profile: UiPacsDicomwebProfile, isZh: boolean, isCurrent: () => boolean) {
  const issue = pacsProfileIssue(profile, isZh)
  if (issue) return { ok: false, message: issue }
  try {
    const { postApi } = await import('../../services/typedApi')
    if (!isCurrent()) return null
    const response = profile.protocol === 'dimse'
      ? await postApi('TestDimseConnectionApiV1PacsDimseTestPost', { profile: toApiPacsDimseProfile(profile) })
      : await postApi('TestDicomwebConnectionApiV1PacsDicomwebTestPost', { profile: toApiPacsDicomwebProfile(profile) })
    if (response.ok) return { ok: true, message: isZh ? '连接成功' : 'Connected' }
  } catch {
    // A remote server or a validation error may echo the request, including credentials.
  }
  return { ok: false, message: isZh ? '连接失败，请检查网络、地址和认证信息。' : 'Could not connect. Check the network, address and credentials.' }
}
