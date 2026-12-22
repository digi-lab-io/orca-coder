import { PluginError, redact } from './errors'
import { VERSION } from './version'

export const USER_AGENT = `orca-coder-remote/${VERSION}`

export type FetchLike = typeof fetch

export async function fetchManual(
  url: string,
  init: {
    origin: string
    token: string
    signal?: AbortSignal
    headers?: Record<string, string>
    method?: string
    body?: string
    fetchImpl?: FetchLike
  }
): Promise<Response> {
  const fetchImpl = init.fetchImpl ?? fetch
  let current = url
  for (let hop = 0; hop < 5; hop++) {
    const headers = new Headers(init.headers)
    headers.set('User-Agent', USER_AGENT)
    if (init.token && new URL(current).origin === init.origin) {
      headers.set('Coder-Session-Token', init.token)
    }
    const response = await fetchImpl(current, {
      method: init.method ?? 'GET',
      headers,
      body: init.body,
      redirect: 'manual',
      signal: init.signal
    })
    if (response.status < 300 || response.status >= 400) return response
    const location = response.headers.get('location')
    await response.arrayBuffer().catch(() => undefined)
    if (!location) {
      throw new PluginError('action_failed', 'Coder redirected without a location.')
    }
    current = new URL(location, current).href
  }
  throw new PluginError('action_failed', 'Coder redirected too many times.')
}

export async function coderJson<T>(
  origin: string,
  path: string,
  token: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal; fetchImpl?: FetchLike } = {}
): Promise<T> {
  const url = new URL(path, origin)
  if (url.origin !== new URL(origin).origin) {
    throw new PluginError('action_failed', 'Refusing to send the session outside the deployment.')
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  let body: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  let response: Response
  try {
    response = await fetchManual(url.href, {
      origin,
      token,
      signal: options.signal,
      headers,
      method: options.method,
      body,
      fetchImpl: options.fetchImpl
    })
  } catch (error) {
    if (error instanceof PluginError) throw error
    throw new PluginError('action_failed', 'Could not reach the Coder deployment.')
  }
  const text = await response.text()
  if (!response.ok) {
    throw new PluginError(
      'action_failed',
      `Coder returned ${response.status} for ${path}. ${redact(text, token).slice(0, 300)}`
    )
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new PluginError('action_failed', `Coder returned a response that was not JSON for ${path}.`)
  }
}
