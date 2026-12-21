import { PluginError } from './errors'

/** Characters the VS Code extension accepts in a deployment URL. `%` is absent on purpose. */
const URL_CHARS = /^[\w\-.~:/[\]@!*+,=]+$/

/**
 * `scheme_host_port`, with an empty default port (`https_host_8443`, `http_host_`).
 * HTTPS on 443 keeps the bare hostname unless it contains `_`.
 */
export function toSafeHost(url: URL): string {
  if (url.protocol === 'https:' && !url.port && !url.hostname.includes('_')) return url.hostname
  return `${url.protocol.slice(0, -1)}_${url.hostname}_${url.port}`
}

/** Accept a deployment origin the plugin can store and later put in an SSH config path. */
export function parseDeployment(value: string, platform = process.platform): { origin: string; safeHost: string } {
  const raw = value.trim()
  if (!raw || !URL_CHARS.test(raw)) {
    throw new PluginError(
      'invalid_params',
      'Enter an http or https URL without spaces, percent-encoding, or extra characters.'
    )
  }
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new PluginError('invalid_params', 'Enter a valid deployment URL.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new PluginError('invalid_params', 'The deployment URL must use http or https.')
  }
  if (url.username || url.password || /[?#]/.test(url.href)) {
    throw new PluginError(
      'invalid_params',
      'The deployment URL cannot include a username, password, query, or fragment.'
    )
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new PluginError('invalid_params', 'The deployment URL cannot include a path.')
  }
  const hostname = url.hostname
  if (!hostname || hostname.includes('..') || !/^[\w.-]+$/.test(hostname)) {
    throw new PluginError('invalid_params', 'This hostname cannot be used in an SSH host name.')
  }
  if (
    platform === 'win32' &&
    (/[<>:"|?*]/.test(hostname) ||
      /[. ]$/.test(hostname) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(hostname))
  ) {
    throw new PluginError('invalid_params', 'This hostname cannot be a folder name on Windows.')
  }
  const safeHost = toSafeHost(url)
  if (!/^[A-Za-z0-9._:-]+$/.test(safeHost)) {
    throw new PluginError('invalid_params', 'This deployment URL cannot be used as an SSH host.')
  }
  return { origin: url.origin, safeHost }
}

/** Owner and workspace names that can sit between `--` in a concrete Host alias. */
export function sshLabel(value: string, kind: 'owner name' | 'workspace name'): string {
  if (!/^\w+(?:-\w+)*$/.test(value)) {
    throw new PluginError('action_failed', `The ${kind} cannot be used in an SSH host name.`)
  }
  return value
}
