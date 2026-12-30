import type { Page } from '@playwright/test'

/** Going offline blocks new requests but Chrome can keep an open WebSocket alive. */
export async function disconnectViewer(page: Page): Promise<void> {
  const transport = await page.evaluateHandle(async () => {
    const { getSocket } = await import('/src/services/socket.ts')
    const socket = getSocket()
    if (!socket?.connected) throw new Error('Expected an established viewer connection')
    return socket.io.engine.transport
  })
  try {
    await page.context().setOffline(true)
    // Break the original transport only. Keep the real reconnect logic running.
    await transport.evaluate(current => { current.close() })
  } finally {
    await transport.dispose()
  }
}
