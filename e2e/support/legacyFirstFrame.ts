/** Simulate the previous handshake when exercising the socket-size fallback. */
export function legacyFirstFrame(data: string | Buffer): string | Buffer {
  if (typeof data !== 'string' || !data.startsWith('42["connected",')) return data
  const [event, greeting] = JSON.parse(data.slice(2))
  if (!Array.isArray(greeting.capabilities)) return data
  greeting.capabilities = greeting.capabilities.filter((key: string) => key !== 'conditional-first-frame-v1')
  return '42' + JSON.stringify([event, greeting])
}
