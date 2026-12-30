// A failed module request can stay failed for the lifetime of a WebKit
// document, even after the connection recovers. Wait for ordinary preloads
// of the selected chunk and its static dependencies before invoking import().
type Index = { files: string[], panes: Record<string, number[]> }
type Asset = { pending?: Promise<void>, failed?: boolean, slot?: Comment }
const requests = new WeakMap<Element, Map<string, Asset>>()
const maxWait = 30_000

function preload(url: string, style: boolean, asset: Asset): Promise<void> {
  return new Promise((resolve, reject) => {
    const link = document.createElement('link')
    // Let the browser attach styles in dependency order. A successful
    // fetch alone does not repair an earlier failed stylesheet in Chrome.
    if (style && document.head.querySelector<HTMLLinkElement>(`link[rel="stylesheet"][href="${url}"]`)?.sheet) {
      resolve()
      return
    }
    link.rel = style ? 'stylesheet' : 'preload'
    if (!style) link.as = 'script'
    link.crossOrigin = ''
    link.href = url
    function finish(ok: boolean) {
      clearTimeout(timer)
      link.onload = link.onerror = null
      if (ok && (!style || link.sheet)) resolve()
      else {
        if (style) {
          asset.slot = document.createComment('viewer style')
          link.replaceWith(asset.slot)
        } else link.remove()
        reject(new Error('Viewer asset unavailable'))
      }
    }
    const timer = setTimeout(() => finish(false), maxWait)
    link.onload = () => finish(true)
    link.onerror = () => finish(false)
    if (asset.slot?.isConnected) asset.slot.replaceWith(link)
    else document.head.appendChild(link)
  })
}

async function recoverScript(url: string) {
  // A second preload may reuse a cached failure. Only a manual retry of a
  // failed asset should incur this fetch. Do not evaluate fetched text.
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), maxWait)
  try {
    const res = await fetch(url, {
      signal: controller.signal, mode: 'cors', credentials: 'same-origin',
      cache: 'reload', redirect: 'error'
    })
    const type = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    const expected = /^(text|application)\/(java|ecma)script$/.test(type)
    if (!res.ok || !expected || !(await res.arrayBuffer()).byteLength) throw new Error('Viewer asset unavailable')
  } finally {
    clearTimeout(timeout)
  }
}

export async function preparePaneAssets(name: string) {
  const meta = document.head.querySelector<HTMLMetaElement>('meta[name="viewer-pane-assets"]')
  if (!meta) return // Development builds have no hashed chunks.
  const { files, panes } = JSON.parse(meta.content) as Index
  let assets = requests.get(meta)
  if (!assets) requests.set(meta, assets = new Map())
  const indices = panes[name] ?? []
  let repairedScript = false
  await Promise.all(indices.map(index => {
    const file = files[index]
    if (!file || !/^assets\/[\w.-]+\.(js|css)$/.test(file)) throw new Error('Invalid viewer asset')
    const url = '/' + file
    let asset = assets.get(url)
    if (!asset) assets.set(url, asset = {})
    const style = file.endsWith('.css')
    if (!style && asset.failed) repairedScript = true
    asset.pending ??= (asset.failed && !style ? recoverScript(url) : preload(url, style, asset)).catch(error => {
      asset.failed = true
      asset.pending = undefined
      throw error
    })
    return asset.pending
  }))
  if (!repairedScript) return
  // Chromium may consume a failed child preload on the first module fetch
  // even after the file has been restored. Only the browser's fetch failure
  // for this pane may be retried. Never repeat arbitrary evaluation errors.
  const urls = new Set(indices.map(index => location.origin + '/' + files[index]))
  return (error: unknown) => {
    const prefix = 'Failed to fetch dynamically imported module: '
    return error instanceof TypeError && error.message.startsWith(prefix) &&
      urls.has(error.message.slice(prefix.length))
  }
}
