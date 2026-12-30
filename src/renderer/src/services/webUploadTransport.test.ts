import { afterEach, describe, expect, it, vi } from 'vitest'
import { webUploadTransport } from './webUploadTransport'

describe('upload destination binding', () => {
  const policies = () => Array.from(document.querySelectorAll<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]'))
  afterEach(() => {
    vi.unstubAllEnvs()
    policies().forEach(tag => tag.remove())
  })
  it('pins network destinations before enabling native progress on a co-hosted deployment', () => {
    vi.stubEnv('PROD', true)
    const server = new URL(location.origin)
    const socket = location.protocol === 'https:' ? 'wss:' : 'ws:'
    for (let upload = 0; upload < 3; upload++) {
      expect(webUploadTransport(server)).toEqual({ adapter: 'xhr' })
      expect(policies().map(tag => tag.content)).toEqual([`connect-src 'self' ${socket}//${server.host}`])
      if (upload === 1) policies().forEach(tag => tag.remove())
    }
  })
  it('rejects redirects for a separate server or a reverse proxy prefix', () => {
    vi.stubEnv('PROD', true)
    for (const server of [new URL('https://separate.invalid'), new URL('/viewer', location.origin)]) {
      expect(webUploadTransport(server)).toEqual({ adapter: 'fetch', fetchOptions: { redirect: 'error' } })
    }
    expect(policies()).toHaveLength(0)
  })
  it('does not alter development sockets', () => {
    vi.stubEnv('PROD', false)
    expect(webUploadTransport(new URL(location.origin)).fetchOptions?.redirect).toBe('error')
    expect(policies()).toHaveLength(0)
  })
})
