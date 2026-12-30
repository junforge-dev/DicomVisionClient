import type { AxiosRequestConfig } from 'axios'

let sameOriginPolicy: HTMLMetaElement | undefined

/**
 * Browser XHR follows 307/308 and replays the entire multipart body. The
 * response URL is only available after the recipient already has the files.
 * Keep native large-file progress on co-hosted builds by restricting network
 * destinations before creating the request. For a separate API or prefix
 * the page origin is not the approved service, so reject all redirects.
 */
export function webUploadTransport(server: URL): Pick<AxiosRequestConfig, 'adapter' | 'fetchOptions'> {
  if (!import.meta.env.PROD || server.origin !== window.location.origin || server.pathname !== '/' ||
      !/^[a-z\d.-]+(?::\d+)?$/i.test(server.host) || !document.head) {
    return { adapter: 'fetch', fetchOptions: { redirect: 'error' } }
  }

  if (!sameOriginPolicy?.isConnected) {
    const socket = server.protocol === 'https:' ? 'wss:' : 'ws:'
    const policy = document.createElement('meta')
    policy.httpEquiv = 'Content-Security-Policy'
    policy.content = `connect-src 'self' ${socket}//${server.host}`
    document.head.appendChild(policy)
    sameOriginPolicy = policy
  }
  return { adapter: 'xhr' }
}
