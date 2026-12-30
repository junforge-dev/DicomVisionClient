import { describe, it, expect, vi } from 'vitest'
import { postFusionRegistrationExport, postFusionRegistrationExportArtifact } from './typedApi'

const post = vi.hoisted(() => vi.fn())
vi.mock('./api', () => ({ api: { post } }))

describe('registration export receipt', () => {
  const payload = { viewId: 'visible', mode: 'br' as const,
    expectedPetDisplay: { petUnit: 'source', petWindowMin: 0, petWindowMax: 22.3439998626709 },
    expectedRegistration: { translateRowMm: 1.5, translateColMm: 0, rotationDegrees: 0 } }
  it.each(['desktop', 'web'])('requires proof of pose verification before using a %s response', async path => {
    const execute = (checkLocal = false) => {
      const data = checkLocal ? { ...payload, displayedPetSettings: { ...payload.expectedPetDisplay, petWindowMax: 13.4064 } } : payload
      return path === 'desktop'
      ? postFusionRegistrationExport({ ...data, outputDirectory: '/chosen' })
      : postFusionRegistrationExportArtifact(data)
    }
    for (const checked of [undefined, '0', 'true']) {
      post.mockResolvedValueOnce({ headers: { 'x-dicomvision-registration-checked': checked }, data: new ArrayBuffer(1) })
      await expect(execute()).rejects.toThrow('registration-check-missing')
    }
    const pose = { 'X-DicomVision-Registration-Checked': '1' }
    const window = { 'X-DicomVision-PET-Display-Checked': '1' }
    const local = { 'X-DicomVision-Local-Display-Checked': '1' }
    const respond = (headers: Record<string, string>) =>
      post.mockResolvedValueOnce({ headers: new Headers(headers), data: new ArrayBuffer(1) })
    for (const missing of [pose, window]) {
      respond(missing)
      await expect(execute()).rejects.toThrow('registration-check-missing')
    }
    respond({ ...pose, ...window })
    await expect(execute(true)).rejects.toThrow('registration-check-missing')
    respond({ ...pose, ...window, ...local })
    await expect(execute(true)).resolves.toBeDefined()
    respond({ ...pose, ...window })
    await expect(execute()).resolves.toBeDefined()
    expect(post).toHaveBeenLastCalledWith(expect.stringContaining('/fusion/registration/export'),
      expect.objectContaining(payload), expect.anything())
  })
})
