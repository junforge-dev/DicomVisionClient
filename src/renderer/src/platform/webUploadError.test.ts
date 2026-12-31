import { expect, it } from 'vitest'
import { webUploadError } from './webUploadError'

it('keeps the original tab open when view protection limits are exceeded', () => {
  const failure = new Error('Upload view protection unavailable')
  expect(webUploadError(failure, true)).toContain('新标签页')
  expect(webUploadError(failure, false)).toContain('Keep this tab open')
})

it('asks for renewed confirmation when the reviewed series list changed', () => {
  const error = new Error('Upload selection changed')
  expect(webUploadError(error, true)).toContain('重新选择')
  expect(webUploadError(error, false)).toContain('confirm')
})

it.each([
  [400, '无法读取', 'Could not read'], [422, '无法读取', 'Could not read'],
  [401, '权限', 'access'], [403, '权限', 'access'], [409, '工作区', 'workspace'],
  [413, '限制', 'limits'], [502, '连接', 'connection']
] as const)('offers safe local recovery guidance for upload status %i', (status, zh, en) => {
  const error = { message: 'private-url', response: { status, data: { detail: 'private-name.dcm' } } }
  expect(webUploadError(error, true)).toContain(zh)
  expect(webUploadError(error, false)).toContain(en)
  expect(webUploadError(error, true) + webUploadError(error, false)).not.toContain('private-')
})

const legacyRetentionConflict = 'The retained selection changed. Refresh before uploading.'

it.each([legacyRetentionConflict, { code: 'retained-selection-changed', path: 'private-file.dcm' }])(
  'explains how to reselect a full series after a retention conflict (%#)', detail => {
    const error = { response: { status: 409, data: { detail } } }
    const zh = webUploadError(error, true)
    const en = webUploadError(error, false)
    expect(zh).toContain('全部原片')
    expect(zh).toContain('取消勾选“重复文件保留已载入的完整序列”')
    expect(en).toContain('all files')
    expect(en).toContain('uncheck “Keep loaded series intact for duplicate files”')
    expect(zh + en).not.toMatch(/private-|Refresh before uploading/)
  }
)

it.each([
  [409, legacyRetentionConflict + ' private-file.dcm'],
  [409, 'The retained selection changed.'],
  [409, { code: 'upload-source-conflict' }],
  [409, { code: 'retained-selection-changed-extra' }],
  [422, legacyRetentionConflict],
  [403, { code: 'retained-selection-changed' }]
] as const)('keeps the generic safe message for unrelated conflicts (%#)', (status, detail) => {
  for (const zh of [true, false]) {
    expect(webUploadError({ response: { status, data: { detail } } }, zh))
      .toBe(webUploadError({ response: { status } }, zh))
  }
})
