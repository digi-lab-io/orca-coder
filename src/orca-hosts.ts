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
 * A folder inside the Coder workspace as the person typed it (`~`, `~/x`, or `/abs/x`), turned into
 * text safe inside double quotes on the remote shell. Only letters, digits, `_`, `.`, `-` and `/`;
 * no `..`, so nothing in it can expand or escape.
 */
export function remoteShellPath(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, '') || '~'
  if (!/^(~|~\/[\w./-]+|\/[\w./-]+)$/.test(trimmed) || trimmed.split('/').includes('..')) {
    throw new Error('Use a folder like ~/myrepo or /home/coder/myrepo: letters, digits, _ . - and / only.')
  }
  return trimmed === '~' ? '$HOME' : trimmed.replace(/^~\//, '$HOME/')
}

/**
 * The absolute path of `path` in the Coder workspace, or `missing` when it does not exist and
 * `create` is false. With `create`, a missing folder is made with `mkdir -p`.
 */
export async function resolveRemoteFolder(
  alias: string,
  path: string,
  create: boolean,
  run: Run = execFileText
): Promise<{ path: string } | { missing: true }> {
  const shell = remoteShellPath(path)
  const make = create ? `mkdir -p "$p" && cd "$p" && pwd -P` : 'echo __missing__'
  const { stdout } = await run('ssh', [alias, `p="${shell}"; if [ -d "$p" ]; then cd "$p" && pwd -P; else ${make}; fi`], baseEnv())
  const out = stdout.trim()
  if (out === '__missing__') return { missing: true }
  if (!/^\/[\w./-]+$/.test(out) || out.split('/').includes('..')) {
    throw new Error(`The Coder workspace did not report the folder ${path}.`)
  }
  return { path: out }
}

export type FolderEntry = { name: string; git: boolean; branch?: string }
export type FolderListing = { home: string; path: string; entries: FolderEntry[]; skipped: number }

const NAME = /^[\w.-]+$/

/** Parses the listing script's output: home, current folder, then `git|dir <name>` lines. */
export function parseListing(stdout: string): FolderListing {
  const [home = '', path = '', ...rest] = stdout.split('\n')
  if (!/^\/[\w./-]*$/.test(home.trim()) || !/^\/[\w./-]*$/.test(path.trim())) {
    throw new Error('The Coder workspace sent a folder listing the plugin could not read.')
  }
  const entries: FolderEntry[] = []
  let skipped = 0
  for (const line of rest) {
    const match = /^(git|dir) ([^\t]+)(?:\t(.*))?$/.exec(line)
    if (!match) continue
    const name = match[2]
    const branch = match[3] && /^[\w./-]+$/.test(match[3]) ? match[3] : undefined
    if (name === '.' || name === '..' || name === '*' || name === '.*') continue
    if (NAME.test(name)) entries.push(branch ? { name, git: match[1] === 'git', branch } : { name, git: match[1] === 'git' })
    else skipped += 1
  }
  entries.sort((a, b) => Number(b.git) - Number(a.git) || a.name.localeCompare(b.name))
  return { home: home.trim(), path: path.trim(), entries, skipped }
}

/**
 * One read-only listing of the subfolders of `path` in the Coder workspace (at most 1000), with
 * dot-folders only when `hidden`. A folder the remote user cannot open fails with its message.
 */
export async function browseRemote(alias: string, path: string, hidden: boolean, run: Run = execFileText): Promise<FolderListing> {
  const shell = remoteShellPath(path)
  const globs = hidden ? '*/ .*/' : '*/'
  const script = `cd "${shell}" || exit 3; printf '%s\\n' "$HOME"; pwd -P; for d in ${globs}; do [ -d "$d" ] || continue; n="\${d%/}"; if [ -d "$n/.git" ]; then printf 'git %s\\t%s\\n' "$n" "$(sed -n 's#^ref: refs/heads/##p' "$n/.git/HEAD" 2>/dev/null)"; else echo "dir $n"; fi; done | head -1000`
  try {
    const { stdout } = await run('ssh', [alias, script], baseEnv())
    return parseListing(stdout)
  } catch (error) {
    const text = error && typeof error === 'object' && 'stderr' in error ? String((error as { stderr: unknown }).stderr) : String(error)
    if (/permission denied/i.test(text)) throw new Error(`Permission denied: ${path}`)
    if (/no such file/i.test(text)) throw new Error(`No such folder: ${path}`)
    throw new Error(`Could not list ${path} over SSH.`)
  }
}

/** Creates `name` inside `parent` (only on the person's confirm) and returns its absolute path. */
export async function createRemoteFolder(alias: string, parent: string, name: string, run: Run = execFileText): Promise<string> {
  if (!NAME.test(name) || name === '.' || name === '..') {
    throw new Error('Use a folder name with letters, digits, _ . and - only.')
  }
  const shell = remoteShellPath(parent)
  const { stdout } = await run('ssh', [alias, `cd "${shell}" && mkdir -p -- "${name}" && cd -- "${name}" && pwd -P`], baseEnv())
  const out = stdout.trim()
  if (!/^\/[\w./-]+$/.test(out)) throw new Error(`The Coder workspace did not report the folder ${name}.`)
  return out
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
