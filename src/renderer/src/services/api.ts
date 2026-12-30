import axios, { AxiosHeaders } from 'axios'
import { getWorkspaceId, WORKSPACE_HEADER, WORKSPACE_LIFETIME_HEADER, workspaceHeaders } from './workspaceIdentity'
import {
  getApiBaseURL,
  getBackendOrigin,
  onApiBaseURLChange,
  resolveBackendAssetUrl,
  setApiBaseURL as setApiBaseURLState
} from './apiBase'

const DEFAULT_API_TIMEOUT_MS = 15000

export const api = axios.create({
  baseURL: getApiBaseURL(),
  timeout: DEFAULT_API_TIMEOUT_MS
})

onApiBaseURLChange((baseURL) => {
  api.defaults.baseURL = baseURL
})

api.interceptors.request.use((config) => {
  const workspaceId = getWorkspaceId()
  config.headers = AxiosHeaders.from(config.headers)
  if (config.headers.has(WORKSPACE_HEADER) && config.headers.get(WORKSPACE_HEADER) !== workspaceId)
    throw new Error('workspace-changed')
  config.headers.delete(WORKSPACE_LIFETIME_HEADER)
  const destination = config.url && /^(?:[a-z]+:|\/\/)/i.test(config.url) ? config.url : config.baseURL
  config.headers.set(workspaceHeaders(workspaceId, destination))
  return config
})

export function setApiBaseURL(baseURL: string): void {
  setApiBaseURLState(baseURL)
}

export { getApiBaseURL, getBackendOrigin, resolveBackendAssetUrl }
