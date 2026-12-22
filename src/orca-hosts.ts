// The host API cannot see SSH targets, the Orca server Orca runs on one, or that server's
// projects (docs/orca-host-api-gap.md). Orca's public CLI can, so the worker uses it:
//   orca host list --json                                   find the target and its server
//   orca repo list --environment <server> --json            is there a project already?
//   orca repo add  --environment <server> --path <dir> --kind folder --json
// `repo add` is the same runtime call (`repo.add`) as "+ project" with that host picked. Orca
// names a project after its folder and the CLI cannot rename it, so each Coder workspace gets
// the folder `coder-<workspace>` in its home, and the sidebar shows that name.
import { existsSync } from 'node:fs'

import { baseEnv, execFileText } from './cli'

export type Run = (file: string, args: readonly string[], env: Record<string, string>) => Promise<{ stdout: string }>

const MAC_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'

export function orcaCli(env: Record<string, string | undefined> = process.env): string {
  if (env.ORCA_CLI_COMMAND) return env.ORCA_CLI_COMMAND
  if (process.platform === 'darwin' && existsSync(MAC_CLI)) return MAC_CLI
  return 'orca'
}

async function orcaJson(args: readonly string[], run: Run): Promise<unknown> {
  const { stdout } = await run(orcaCli(), [...args, '--json'], baseEnv())
  const parsed = JSON.parse(stdout) as { ok?: boolean; result?: unknown; error?: { message?: string } }
  if (parsed.ok === false) throw new Error(parsed.error?.message ?? 'The orca CLI refused the call.')
  return parsed.result
}

function rows(value: unknown, key: string): Record<string, unknown>[] {
  const list = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : null
  return Array.isArray(list) ? list.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : []
}

export type OrcaHost =
  | { kind: 'none' }
  | { kind: 'disconnected'; name: string; hostId: string }
  | { kind: 'no-server'; name: string }
  | { kind: 'server'; name: string; server: string }

/** Where the SSH host block stands in Orca: no target, not connected, no Orca server, or ready. */
export function orcaHostFrom(result: unknown, aliases: readonly string[]): OrcaHost {
  const wanted = new Set(aliases.map((alias) => alias.toLowerCase()))
  const named = (row: Record<string, unknown>) => typeof row.name === 'string' && wanted.has(row.name.toLowerCase())
  const hosts = rows(result, 'hosts')
  const target = hosts.find((row) => row.kind === 'ssh' && named(row))
  if (!target) return { kind: 'none' }
  const name = String(target.name)
  if (target.connected !== true) return { kind: 'disconnected', name, hostId: String(target.id) }
  const server = hosts.find((row) => row.kind === 'environment' && named(row))
  return server ? { kind: 'server', name, server: String(server.name) } : { kind: 'no-server', name }
}

export async function findOrcaHost(aliases: readonly string[], run: Run = execFileText): Promise<OrcaHost> {
  try {
    return orcaHostFrom(await orcaJson(['host', 'list'], run), aliases)
  } catch {
    return { kind: 'none' }
  }
}

/**
 * Asks Orca to connect the target with `orca host connect`, a command Orca 1.4.316 does not have
 * (docs/orca-upstream-host-connect.draft.patch). Any failure, an unknown command included, is
 * false: the caller then shows the "connect it once" hint as before.
 */
export async function connectTarget(hostId: string, run: Run = execFileText): Promise<boolean> {
  try {
    const result = await orcaJson(['host', 'connect', '--host', hostId.startsWith('ssh:') ? hostId : `ssh:${hostId}`], run)
    const connected = result && typeof result === 'object' ? (result as Record<string, unknown>).connected : null
    return !!connected && typeof connected === 'object' && (connected as Record<string, unknown>).status === 'connected'
  } catch {
    return false
  }
}

/** After a connect, Orca starts its server on the host; wait up to `tries` × 2 s for it to be listed. */
export async function waitForServer(aliases: readonly string[], tries = 15, run: Run = execFileText): Promise<OrcaHost> {
  let host: OrcaHost = { kind: 'none' }
  for (let attempt = 0; attempt < tries; attempt++) {
    host = await findOrcaHost(aliases, run)
    if (host.kind === 'server') return host
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  return host
}

export type RemoteProject = { name: string; path: string; added: boolean }

/** The project folder for one Coder workspace: `coder-<workspace>` in the remote home. */
export function projectFolderName(workspace: string): string {
  if (!/^\w+(?:-\w+)*$/.test(workspace)) throw new Error('The workspace name cannot be a folder name.')
  return `coder-${workspace}`
}

/**
 * Creates `$HOME/coder-<workspace>` in the Coder workspace if it is missing (`mkdir -p`, so a second
 * click changes nothing) and returns its absolute path.
 */
export async function ensureRemoteFolder(alias: string, workspace: string, run: Run = execFileText): Promise<string> {
  const folder = projectFolderName(workspace)
  const { stdout } = await run('ssh', [alias, `mkdir -p "$HOME/${folder}" && printf %s "$HOME/${folder}"`], baseEnv())
  const path = stdout.trim()
  if (!/^\/[\w./-]+$/.test(path) || path.includes('..') || !path.endsWith(`/${folder}`)) {
    throw new Error(`The Coder workspace did not report its ${folder} folder.`)
  }
  return path
}

/**
 * The project on `server` at exactly `path`, else a new folder project there. Reads first, so a
 * second click never adds a second project, and other projects on the server are never touched.
 */
export async function ensureRemoteProject(server: string, path: string, run: Run = execFileText): Promise<RemoteProject> {
  const listed = rows(await orcaJson(['repo', 'list', '--environment', server], run), 'repos')
  const existing = listed.find((repo) => repo.path === path)
  if (existing) {
    return { name: String(existing.displayName ?? path), path, added: false }
  }
  const added = await orcaJson(['repo', 'add', '--environment', server, '--path', path, '--kind', 'folder'], run)
  const repo = added && typeof added === 'object' ? ((added as Record<string, unknown>).repo as Record<string, unknown> | undefined) : undefined
  return { name: String(repo?.displayName ?? path), path: String(repo?.path ?? path), added: true }
}

export type RemovalStep = { step: string; result: 'done' | 'skipped' | 'failed'; detail: string }

/**
 * "Remove from Orca" for a deleted Coder workspace, run only on the person's click: forget the
 * managed Orca server named `alias`, then remove the SSH target named `alias`. Exact names only;
 * every other server, host and project is left alone. Each step reports what happened.
 */
export async function removeFromOrca(alias: string, run: Run = execFileText): Promise<RemovalStep[]> {
  if (!/^coder-[A-Za-z0-9._-]+$/.test(alias)) throw new Error('Only coder-<workspace> hosts can be removed here.')
  const steps: RemovalStep[] = []
  const attempt = async (step: string, args: readonly string[]) => {
    try {
      await orcaJson(args, run)
      steps.push({ step, result: 'done', detail: '' })
    } catch (error) {
      steps.push({ step, result: 'failed', detail: error instanceof Error ? error.message : String(error) })
    }
  }

  let servers: Record<string, unknown>[] = []
  try {
    servers = rows(await orcaJson(['environment', 'list'], run), 'environments')
  } catch (error) {
    steps.push({ step: 'Orca server', result: 'failed', detail: error instanceof Error ? error.message : String(error) })
  }
  const server = servers.find((row) => row.name === alias)
  if (server) await attempt('Orca server', ['environment', 'forget', '--environment', alias, '--yes'])
  else if (!steps.length) steps.push({ step: 'Orca server', result: 'skipped', detail: 'none' })

  let targets: Record<string, unknown>[] = []
  try {
    targets = rows(await orcaJson(['host', 'list'], run), 'hosts').filter((row) => row.kind === 'ssh' && row.name === alias)
  } catch (error) {
    steps.push({ step: 'SSH host', result: 'failed', detail: error instanceof Error ? error.message : String(error) })
    return steps
  }
  if (targets.length === 0) steps.push({ step: 'SSH host', result: 'skipped', detail: 'none' })
  for (const target of targets) {
    const id = String(target.id)
    await attempt('SSH host', ['host', 'rm', '--host', id.startsWith('ssh:') ? id : `ssh:${id}`])
  }
  return steps
}
