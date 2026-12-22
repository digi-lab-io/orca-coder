import { coderJson, fetchManual, type FetchLike } from './api'
import { PluginError } from './errors'
import type { WorkspaceInfo } from './protocol'

const ID = /^[\w-]+$/

export type WorkspaceRecord = WorkspaceInfo & { templateVersionId: string }

type BuildInfo = { version?: string }
type UserInfo = { username?: string }
type RawBuild = { status?: string; template_version_id?: string }
type RawWorkspace = { id?: string; name?: string; owner_name?: string; latest_build?: RawBuild }

function asRecord(value: unknown): WorkspaceRecord | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as RawWorkspace
  if (!raw.id || !ID.test(raw.id) || !raw.name || !raw.owner_name) return null
  return {
    id: raw.id,
    name: raw.name,
    owner: raw.owner_name,
    status: (raw.latest_build?.status ?? 'unknown').toLowerCase(),
    templateVersionId: raw.latest_build?.template_version_id ?? ''
  }
}

export async function fetchBuildVersion(
  origin: string,
  token: string,
  signal: AbortSignal | undefined,
  fetchImpl: FetchLike | undefined
): Promise<string> {
  const info = await coderJson<BuildInfo>(origin, '/api/v2/buildinfo', token, { signal, fetchImpl })
  if (!info.version) throw new PluginError('action_failed', 'Coder did not report a version.')
  return info.version
}

export async function fetchCurrentUser(
  origin: string,
  token: string,
  signal: AbortSignal | undefined,
  fetchImpl?: FetchLike
): Promise<string> {
  const me = await coderJson<UserInfo>(origin, '/api/v2/users/me', token, { signal, fetchImpl })
  if (!me.username) throw new PluginError('action_failed', 'Coder did not report a username.')
  return me.username
}

export async function fetchWorkspaces(
  origin: string,
  token: string,
  signal: AbortSignal | undefined,
  fetchImpl?: FetchLike
): Promise<WorkspaceRecord[]> {
  const body = await coderJson<unknown>(
    origin,
    '/api/v2/workspaces?q=owner:me&limit=100',
    token,
    { signal, fetchImpl }
  )
  const list = Array.isArray(body)
    ? body
    : body && typeof body === 'object' && Array.isArray((body as { workspaces?: unknown }).workspaces)
      ? (body as { workspaces: unknown[] }).workspaces
      : null
  if (!list) throw new PluginError('action_failed', 'Coder returned a workspace list the plugin could not read.')
  return list.map(asRecord).filter((item): item is WorkspaceRecord => item !== null)
}

export async function fetchWorkspace(
  origin: string,
  token: string,
  workspaceId: string,
  signal: AbortSignal | undefined,
  fetchImpl?: FetchLike
): Promise<WorkspaceRecord> {
  if (!ID.test(workspaceId)) throw new PluginError('invalid_params', 'That workspace id is not valid.')
  const raw = await coderJson<unknown>(origin, `/api/v2/workspaces/${workspaceId}`, token, { signal, fetchImpl })
  const workspace = asRecord(raw)
  if (!workspace) throw new PluginError('action_failed', 'Coder returned a workspace the plugin could not read.')
  return workspace
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new PluginError('action_failed', 'Cancelled.')
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new PluginError('action_failed', 'Cancelled.'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** POST a start build, then poll every 2 seconds, `attempts` times. Returns the status at the end. */
export async function startWorkspace(
  origin: string,
  token: string,
  workspaceId: string,
  signal: AbortSignal | undefined,
  fetchImpl?: FetchLike,
  attempts = 15
): Promise<string> {
  const current = await fetchWorkspace(origin, token, workspaceId, signal, fetchImpl)
  if (current.status === 'running') return current.status
  if (!current.templateVersionId || !ID.test(current.templateVersionId)) {
    throw new PluginError('action_failed', 'This workspace has no template version to start.')
  }
  await coderJson(origin, `/api/v2/workspaces/${workspaceId}/builds`, token, {
    method: 'POST',
    body: { transition: 'start', template_version_id: current.templateVersionId },
    signal,
    fetchImpl
  })
  let status = 'starting'
  for (let attempt = 0; attempt < attempts; attempt++) {
    await sleep(2000, signal)
    status = (await fetchWorkspace(origin, token, workspaceId, signal, fetchImpl)).status
    if (status === 'running' || status === 'stopped' || status === 'failed' || status === 'canceled' || status === 'cancelled') {
      return status
    }
  }
  return status
}

/** How long sign-out and Remove deployment wait for the server before removing local data anyway. */
export const LOGOUT_TIMEOUT_MS = 5000

export type SessionEnd = { ended: true } | { ended: false; reason: string }

/**
 * Ends this session on the Coder server: `POST /api/v2/users/logout` deletes exactly the API key
 * the request is made with (coderd `postLogout` → `DeleteAPIKeyByID`). The same call `coder
 * logout` makes, without needing the CLI. A 401 means the token is already invalid, which counts
 * as ended. The token only goes to the deployment origin (`fetchManual`).
 */
export async function endSession(origin: string, token: string, fetchImpl?: FetchLike): Promise<SessionEnd> {
  try {
    const response = await fetchManual(`${origin}/api/v2/users/logout`, {
      origin,
      token,
      method: 'POST',
      signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS),
      fetchImpl
    })
    if (response.ok || response.status === 401) return { ended: true }
    return { ended: false, reason: `the server answered ${response.status}` }
  } catch (error) {
    const name = error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : ''
    return { ended: false, reason: name === 'TimeoutError' ? 'no answer within 5 seconds' : 'it could not be reached' }
  }
}

/** What the person reads when the server did not end the session. Never contains the token. */
export function sessionLeftOpen(host: string, reason: string): string {
  return `Removed on this computer, but ${host} did not end the session (${reason}). The token stays valid on the server until it expires, after 7 days with Coder's default token lifetime. Coder's Account → Tokens page does not list this kind of session, so it cannot be revoked there.`
}
