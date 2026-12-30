import { expect, it } from 'vitest'
import { toApiPacsDicomwebProfile } from './pacsProfileApi'
import { createPacsProfile, pacsProfileEndpoint, pacsProfileForStorage, patchPacsProfile } from './pacsProfileUtils'

const example = { ...createPacsProfile(), baseUrl: 'https://pacs.example', username: 'operator', password: 'example-password', bearerToken: 'example-token' }

it.each(['none', 'basic', 'bearer'] as const)('sends credentials only for %s authentication', authType => {
  expect(toApiPacsDicomwebProfile({ ...example, authType })).toMatchObject({
    username: authType === 'basic' ? example.username : null,
    password: authType === 'basic' ? example.password : null,
    bearerToken: authType === 'bearer' ? example.bearerToken : null
  })
})

it.each([
  { baseUrl: 'https://operator:private@pacs.example' },
  { baseUrl: 'https://pacs.example?private' },
  { qidoPath: 'https://private.example/rs' },
  { qidoPath: '//private.example/rs' },
  { qidoPath: '/https://operator:private@pacs.example/rs' },
  { wadoPath: '/http://private.example/rs' },
  { baseUrl: 'http:///private.example' },
  { wadoPath: '/dicom-web#private' },
  { wadoPath: '/dicom-web?private' },
  { protocol: 'dimse' as const },
  { authType: 'basic' as const, password: '' },
  { authType: 'bearer' as const, bearerToken: '   ' }
])('prevents a request with unsupported endpoints or absent credentials (%j)', patch => {
  const profile = { ...example, ...patch }
  expect(() => toApiPacsDicomwebProfile(profile)).toThrow()
  expect(pacsProfileEndpoint(profile)).not.toContain('private')
})

it('preserves same-origin service URLs and clears secrets on account or endpoint changes only', () => {
  const basic = { ...example, authType: 'basic' as const, qidoPath: 'https://pacs.example/rs' }
  expect(toApiPacsDicomwebProfile(basic).qidoPath).toBe(basic.qidoPath)
  expect(patchPacsProfile(basic, { name: 'New display name' }).password).toBe(example.password)
  for (const patch of [{ username: 'two' }, { wadoPath: '/new' }, { baseUrl: 'https://new.example' }, { protocol: 'dimse' as const }]) {
    expect(patchPacsProfile(basic, patch)).toMatchObject({ password: '', bearerToken: '' })
  }
})

it('requires a session opt-in for Basic with an empty password and resets it on account changes', () => {
  const account = { ...example, authType: 'basic' as const, password: '' }
  expect(() => toApiPacsDicomwebProfile(account)).toThrow()
  const confirmed = patchPacsProfile(account, { allowEmptyPassword: true })
  expect(toApiPacsDicomwebProfile(confirmed)).toMatchObject({ authType: 'basic', username: account.username, password: '', bearerToken: null })
  expect(pacsProfileForStorage(confirmed)).not.toHaveProperty('allowEmptyPassword')
  for (const change of [{ username: 'new' }, { baseUrl: 'https://new.example' }, { enabled: false }, { authType: 'none' as const }]) {
    expect(patchPacsProfile(confirmed, change).allowEmptyPassword).toBeFalsy()
  }
  expect(() => toApiPacsDicomwebProfile({ ...confirmed, username: ' ' })).toThrow()
  const updated = patchPacsProfile(confirmed, { password: 'another' })
  expect(updated.allowEmptyPassword).toBeFalsy()
  expect(() => toApiPacsDicomwebProfile(patchPacsProfile(updated, { password: '' }))).toThrow()
})
