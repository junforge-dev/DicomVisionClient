import type { Page } from '@playwright/test'

type Scenario = 'delayed confirmations' | 'missing subscription' | 'lost first image' | 'reconnect'

/** Keep the socket downlink in order while HTTP can still complete. */
export async function observeRemoteStackLink(page: Page, scenario: Scenario) {
  const silent: string[] = []
  const renders: { id: string; policy: string }[] = []
  const frames: { id: string; bytes: number; connection: number; sameAsFirst?: boolean }[] = []
  const firstImages = new Map<string, Buffer>()
  const buffered: (() => void)[] = []
  let hold = false, connections = 0
  let disconnect!: () => Promise<void>
  await page.routeWebSocket(/\/socket\.io\//, client => {
    const connection = ++connections
    const server = client.connectToServer()
    if (connection === 1) disconnect = async () => {
      await Promise.all([client.close({ code: 1012 }), server.close()])
    }
    client.onMessage(data => {
      if (typeof data === 'string' && data.includes('["bind_view",')) {
        const [, bind] = JSON.parse(data.slice(data.indexOf('[')))
        if (bind.render === false) {
          silent.push(bind.viewId)
          if (scenario === 'missing subscription') return
          hold = scenario !== 'reconnect'
        } else {
          renders.push({ id: bind.viewId, policy: bind.renderIfUnbound ? 'if-unbound' : 'always' })
        }
      }
      server.send(data)
    })
    let pending: string | undefined
    server.onMessage(data => {
      // Discard both the envelope and attachment of exactly one image.
      const discard = !frames.length && scenario === 'lost first image'
      if (typeof data === 'string' && data.startsWith('451-["image_update",')) {
        pending = JSON.parse(data.slice(4))[1].viewId
        if (discard) return
      } else if (typeof data !== 'string' && pending) {
        const first = firstImages.get(pending)
        frames.push({ id: pending, bytes: data.length, connection, sameAsFirst: first?.equals(data) })
        if (!first) firstImages.set(pending, data)
        pending = undefined
        if (discard) return
      }
      if (hold) buffered.push(() => client.send(data))
      else client.send(data)
    })
  })
  return {
    silent, renders, frames,
    disconnect: () => disconnect(),
    release() {
      hold = false
      for (const send of buffered.splice(0)) send()
    }
  }
}
