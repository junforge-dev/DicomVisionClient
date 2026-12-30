/** Older browsers may expose getRandomValues without the UUID convenience method. */
export function tryRandomUuid(): string | undefined {
  const cryptoApi = globalThis.crypto
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID()
  if (typeof cryptoApi?.getRandomValues !== 'function') return

  const bytes = new Uint8Array(16)
  cryptoApi.getRandomValues(bytes)
  if (!bytes.some(value => value !== 0)) return
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function randomUuid(): string {
  const id = tryRandomUuid()
  if (!id) throw new Error('Browser cannot generate a unique identifier')
  return id
}
