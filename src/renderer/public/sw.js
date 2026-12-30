// Older builds cached the most recent navigation as the home page, even when it
// came from another application. Remove only this viewer's legacy cache.
self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      await caches.delete('dicomvision-web-shell-v1')
    } catch {
      // Storage can be unavailable. Keep the old worker from serving a cached response.
    }
    await self.clients.claim()
  })())
})

function offlinePage() {
  const zh = self.navigator.language.toLowerCase().startsWith('zh')
  const title = zh ? '无法连接到影像服务器' : 'Cannot reach the imaging server'
  const message = zh ? '请检查网络连接，然后重试。' : 'Check your network connection and try again.'
  return new Response(`<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>DicomVision · ${title}</title>
  <style>
    body{background:#11161b;color:#eff6ff;font:1rem/1.5 system-ui;margin:0;padding:clamp(20px,12vh,120px) 24px}
    main{max-width:32rem;margin:auto}
    strong{color:#8fd1ff}h1{font-size:1.5rem;margin:1rem 0 .5rem}
    p{color:#c1cdd8;margin:.5rem 0 1.5rem}
    a{display:inline-block;padding:12px 24px;border-radius:8px;background:#8fd1ff;color:#11161b;font-weight:600;text-decoration:none}
  </style>
</head>
<body>
  <main><strong>DicomVision</strong><h1>${title}</h1><p>${message}</p><a href="">${zh ? '重试' : 'Retry'}</a></main>
</body>
</html>`, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'"
    }
  })
}

// Some browsers reuse a cacheable navigation response before the next fetch
// event. The request's cache mode alone cannot keep that response private.
function privateEntry(response) {
  if (!response.ok || response.redirected || !response.body) return response
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'private, no-store')
  // Fetch already decoded the body handed to this response.
  headers.delete('Content-Encoding')
  headers.delete('Content-Length')
  return new Response(response.body, {
    headers, status: response.status, statusText: response.statusText
  })
}

// Never persist pages, patient data, or query strings. Static assets keep the
// server's normal HTTP caching policy. Only a failed app launch gets a fallback.
const entries = new Set(['/', '/index.html', '/m', '/m/'])
self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || request.mode !== 'navigate') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.search || !entries.has(url.pathname)) return
  event.respondWith(fetch(request, { cache: 'no-store' }).then(privateEntry, offlinePage))
})
