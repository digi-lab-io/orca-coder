// Orca starts this worker on the first plugin.request. Sessions stay in secrets, and the
// CLI binary stays in the plugin data directory, never in the repo or in a request body.
import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { JsonValue, OrcaWorkerApi } from 'orca/worker'

import { ensureCli, loginCli } from './cli'
import { endSession, fetchCurrentUser, fetchWorkspace, fetchWorkspaces, sessionLeftOpen, startWorkspace } from './coder'
import { errorMessage, PluginError, redact } from './errors'
import { deploymentPaths, pluginDataDir, pluginRootFrom } from './locations'
import { binaryName } from './platform'
import type { DeploymentInfo, WorkspaceInfo } from './protocol'
import { chooseAliases, hostBlock, hostNames, proxyCommand } from './ssh-block'
import { removeGoneHosts, removeHostByAlias, sshConfigPath, stripHostBlocks, writeWorkspaceHost } from './ssh-file'
import {
  connectTarget,
  browseRemote,
  createRemoteFolder,
  projectFolderName,
  resolveRemoteFolder,
  ensureRemoteProject,
  findOrcaHost,
  type OrcaHost,
  removeFromOrca,
  waitForServer
} from './orca-hosts'
import { parseDeployment } from './url'
import { VERSION } from './version'

type Deployment = { url: string; safeHost: string; username: string }

function deploymentsFrom(value: unknown): Deployment[] {
  if (!Array.isArray(value)) return []
  const deployments: Deployment[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    if (
      typeof record.url === 'string' &&
      typeof record.safeHost === 'string' &&
      typeof record.username === 'string'
    ) {
      deployments.push({ url: record.url, safeHost: record.safeHost, username: record.username })
    }
  }
  return deployments
}

function secretKey(safeHost: string): string {
  return `session:${safeHost}`
}

function fail(error: unknown, token = ''): PluginError {
  if (error instanceof PluginError) {
    return token && error.message.includes(token)
      ? new PluginError(error.code, redact(error.message, token))
      : error
  }
  return new PluginError('action_failed', redact(errorMessage(error), token))
}

async function readDeployments(orca: OrcaWorkerApi): Promise<Deployment[]> {
  return deploymentsFrom(await orca.storage.get('deployments'))
}

async function writeDeployments(orca: OrcaWorkerApi, deployments: Deployment[]): Promise<void> {
  await orca.storage.set('deployments', deployments as unknown as JsonValue)
}

async function withSessions(orca: OrcaWorkerApi, deployments: Deployment[]): Promise<DeploymentInfo[]> {
  const infos: DeploymentInfo[] = []
  for (const deployment of deployments) {
    const token = await orca.secrets.get(secretKey(deployment.safeHost))
    infos.push({ ...deployment, signedIn: !!token })
  }
  return infos
}

function findDeployment(deployments: Deployment[], safeHost: string): Deployment {
  const found = deployments.find((item) => item.safeHost === safeHost)
  if (!found) throw new PluginError('invalid_params', 'Add that deployment first.')
  return found
}

async function requireToken(orca: OrcaWorkerApi, safeHost: string): Promise<string> {
  const token = await orca.secrets.get(secretKey(safeHost))
  if (!token) throw new PluginError('action_failed', 'Sign in before continuing.')
  return token
}

function publicWorkspace(workspace: { id: string; name: string; owner: string; status: string }): WorkspaceInfo {
  return { id: workspace.id, name: workspace.name, owner: workspace.owner, status: workspace.status }
}

/** The one step the person does in Orca; the panel then waits and finishes by itself. */
export function connectStep(host: OrcaHost, alias: string, platform = process.platform): string {
  if (host.kind === 'server') return ''
  if (host.kind === 'no-server') return `${host.name} is connected. Waiting for Orca to start its server there.`
  // Labels as Orca shows them: the Settings section "SSH hosts", the host card's "Connect", the
  // toolbar's "Restore removed hosts…" (Orca's import never re-adds a removed host), and the
  // Create worktree shortcut (`workspace.create`, Mod+N).
  const create = platform === 'darwin' ? '⌘N' : 'Ctrl+N'
  return `Open Settings → SSH hosts and click Connect next to ${alias}. If ${alias} is not listed, click Restore removed hosts… there first. Then press ${create} and pick ${alias} under Run on.`
}

/** Remote folder per `<safeHost>/<workspaceId>`, as an absolute path in the Coder workspace. */
async function readFolders(orca: OrcaWorkerApi): Promise<Record<string, string>> {
  const value = await orca.storage.get('folders')
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const folders: Record<string, string> = {}
  for (const [key, path] of Object.entries(value)) if (typeof path === 'string') folders[key] = path
  return folders
}

/** Ends the stored session on the server; null when it ended (or was already invalid). */
async function endServerSession(orca: OrcaWorkerApi, deployment: Deployment): Promise<string | null> {
  const token = await orca.secrets.get(secretKey(deployment.safeHost))
  if (!token) return null
  const result = await endSession(deployment.url, token)
  if (result.ended) return null
  orca.log(`Could not end the session on ${deployment.safeHost}: ${result.reason}.`)
  return sessionLeftOpen(new URL(deployment.url).host, result.reason)
}

const BUSY = new Set(['pending', 'starting'])

async function waitRunning(origin: string, token: string, workspaceId: string, signal?: AbortSignal): Promise<string> {
  let status = 'starting'
  for (let attempt = 0; attempt < 40 && BUSY.has(status); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    if (signal?.aborted) throw new PluginError('action_failed', 'Cancelled.')
    status = (await fetchWorkspace(origin, token, workspaceId, signal)).status
  }
  return status
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('state.get', async () => ({
    version: VERSION,
    deployments: await withSessions(orca, await readDeployments(orca))
  }))

  orca.panels.handle('deployment.add', async ({ url }) => {
    const parsed = parseDeployment(url)
    const deployments = await readDeployments(orca)
    const existing = deployments.find((item) => item.safeHost === parsed.safeHost)
    if (existing) existing.url = parsed.origin
    else deployments.push({ url: parsed.origin, safeHost: parsed.safeHost, username: '' })
    await writeDeployments(orca, deployments)
    return { deployments: await withSessions(orca, deployments) }
  })

  orca.panels.handle('deployment.remove', async ({ safeHost }) => {
    const all = await readDeployments(orca)
    const removed = all.find((item) => item.safeHost === safeHost)
    // End the session on the server first; local data goes either way.
    let warning = removed ? await endServerSession(orca, removed) : null
    const deployments = all.filter((item) => item.safeHost !== safeHost)
    await writeDeployments(orca, deployments)
    await orca.secrets.delete(secretKey(safeHost))
    try {
      await stripHostBlocks(sshConfigPath(), `coder-orca.${safeHost}--`)
    } catch (error) {
      warning ??= 'The deployment was removed, but its SSH host block is still in the SSH config.'
      orca.log(`SSH config cleanup failed for ${safeHost}: ${errorMessage(error)}`)
    }
    try {
      const paths = deploymentPaths(await pluginDataDir(orca.storage), safeHost, binaryName())
      await rm(dirname(paths.binaryPath), { recursive: true, force: true })
      await rm(paths.configDir, { recursive: true, force: true })
    } catch (error) {
      warning ??= 'The deployment was removed, but its downloaded CLI is still on disk.'
      orca.log(`CLI cleanup failed for ${safeHost}: ${errorMessage(error)}`)
    }
    return { deployments: await withSessions(orca, deployments), warning }
  })

  orca.panels.handle('session.check', async ({ safeHost }, context) => {
    const deployments = await readDeployments(orca)
    const deployment = findDeployment(deployments, safeHost)
    const token = await requireToken(orca, safeHost)
    try {
      const username = await fetchCurrentUser(deployment.url, token, context.signal)
      deployment.username = username
      await writeDeployments(orca, deployments)
      orca.log(`Signed in to ${deployment.safeHost} as ${username}.`)
      return { username }
    } catch (error) {
      await orca.secrets.delete(secretKey(safeHost))
      throw fail(error, token)
    }
  })

  orca.panels.handle('session.forget', async ({ safeHost }) => {
    const deployments = await readDeployments(orca)
    const deployment = findDeployment(deployments, safeHost)
    // End the session on the server first (no CLI needed); local data goes either way.
    let warning = await endServerSession(orca, deployment)
    await orca.secrets.delete(secretKey(safeHost))
    deployment.username = ''
    await writeDeployments(orca, deployments)
    try {
      // The CLI's own copy of the token lives in its config directory.
      const paths = deploymentPaths(await pluginDataDir(orca.storage), safeHost, binaryName())
      await rm(paths.configDir, { recursive: true, force: true })
    } catch (error) {
      warning ??= 'Signed out, but the CLI config directory with its copy of the token could not be removed.'
      orca.log(`CLI config cleanup failed for ${safeHost}: ${errorMessage(error)}`)
    }
    return { deployments: await withSessions(orca, deployments), warning }
  })

  orca.panels.handle('workspaces.list', async ({ safeHost }, context) => {
    const deployment = findDeployment(await readDeployments(orca), safeHost)
    const token = await requireToken(orca, safeHost)
    try {
      const workspaces = (await fetchWorkspaces(deployment.url, token, context.signal)).filter(
        (item) => item.status !== 'deleted'
      )
      let gone: string[] = []
      try {
        const keep = new Set(workspaces.map((item) => hostNames(safeHost, item.owner, item.name).alias))
        gone = await removeGoneHosts(sshConfigPath(), `coder-orca.${safeHost}--`, keep)
        if (gone.length > 0) orca.log(`Removed the SSH hosts of deleted workspaces: ${gone.join(', ')}.`)
      } catch (error) {
        orca.log(`Could not clean up SSH hosts of deleted workspaces: ${errorMessage(error)}`)
      }
      return { workspaces: workspaces.map(publicWorkspace), gone }
    } catch (error) {
      throw fail(error, token)
    }
  })

  orca.panels.handle('host.remove', async ({ alias }) => {
    const steps = await removeFromOrca(alias)
    try {
      const removed = await removeHostByAlias(sshConfigPath(), alias)
      steps.push({ step: 'SSH config entry', result: removed ? 'done' : 'skipped', detail: removed ? '' : 'none' })
    } catch (error) {
      steps.push({ step: 'SSH config entry', result: 'failed', detail: errorMessage(error) })
    }
    orca.log(`Remove from Orca ${alias}: ${steps.map((step) => `${step.step} ${step.result}`).join(', ')}.`)
    return { steps }
  })

  orca.panels.handle('target.state', async ({ aliases }) => {
    for (const alias of aliases) {
      if (!/^[A-Za-z0-9._:-]+$/.test(alias)) throw new PluginError('invalid_params', 'That SSH host name is not valid.')
    }
    const host = await findOrcaHost(aliases)
    return { kind: host.kind, step: connectStep(host, aliases[0] ?? '') }
  })

  // The folder browser: only the plugin's own coder-<workspace> hosts, read-only except for the
  // person's confirmed "New folder here".
  const coderAlias = (alias: string) => {
    if (!/^coder-[\w.-]+$/.test(alias)) throw new PluginError('invalid_params', 'Only coder-<workspace> hosts can be browsed.')
    return alias
  }
  orca.panels.handle('folder.list', async ({ alias, path, hidden }) => {
    try {
      return await browseRemote(coderAlias(alias), path, hidden)
    } catch (error) {
      throw new PluginError('action_failed', errorMessage(error))
    }
  })
  orca.panels.handle('folder.create', async ({ alias, parent, name }) => {
    try {
      return { path: await createRemoteFolder(coderAlias(alias), parent, name) }
    } catch (error) {
      throw new PluginError('action_failed', errorMessage(error))
    }
  })

  orca.panels.handle('folder.forget', async ({ safeHost, workspaceId }) => {
    const folders = await readFolders(orca)
    delete folders[`${safeHost}/${workspaceId}`]
    await orca.storage.set('folders', folders)
    return { ok: true as const }
  })

  orca.panels.handle('workspace.openInOrca', async (request, context) => {
    const { safeHost, workspaceId } = request
    const deployment = findDeployment(await readDeployments(orca), safeHost)
    const token = await requireToken(orca, safeHost)
    const progress = (phase: 'start' | 'download' | 'verify' | 'project') =>
      orca.panels.post('open.progress', { safeHost, phase })
    try {
      let workspace = await fetchWorkspace(deployment.url, token, workspaceId, context.signal)
      if (workspace.status !== 'running') {
        progress('start')
        // ponytail: one start, then about 80 s of polling; a slower template needs a second click.
        const status = BUSY.has(workspace.status)
          ? await waitRunning(deployment.url, token, workspaceId, context.signal)
          : await startWorkspace(deployment.url, token, workspaceId, context.signal, undefined, 40)
        if (status !== 'running') {
          throw new PluginError('action_failed', `The workspace is ${status}. Try again when it is running.`)
        }
        workspace = await fetchWorkspace(deployment.url, token, workspaceId, context.signal)
      }
      const paths = await ensureCli({
        dataDir: await pluginDataDir(orca.storage),
        safeHost,
        origin: deployment.url,
        token,
        pluginRoot: pluginRootFrom(import.meta.url),
        signal: context.signal,
        onProgress: progress
      })
      await loginCli({
        bin: paths.binaryPath,
        configDir: paths.configDir,
        url: deployment.url,
        token,
        signal: context.signal
      })
      const names = hostNames(safeHost, workspace.owner, workspace.name)
      const proxy = proxyCommand({
        binaryPath: paths.binaryPath,
        configDir: paths.configDir,
        networkDir: paths.networkDir,
        hostPrefix: names.prefix
      })
      const configPath = sshConfigPath()
      const host = { hostName: names.alias, owner: workspace.owner, workspace: workspace.name, safeHost, proxy }
      let written: { aliases: string[]; block: string }
      try {
        written = await writeWorkspaceHost(configPath, host)
      } catch (error) {
        orca.log(`Could not write the SSH config for ${names.alias}.`)
        const aliases = chooseAliases('', host)
        const block = hostBlock({ aliases, hostName: names.alias, proxy })
        return {
          hostAlias: aliases[0],
          block,
          configPath,
          written: false,
          writeError: errorMessage(error),
          project: null,
          guide: null,
          choose: null,
          confirmCreate: null,
          folder: null
        }
      }
      const alias = written.aliases[0]
      const none = { project: null, guide: null, choose: null, confirmCreate: null, folder: null }
      const done = { hostAlias: alias, block: written.block, configPath, written: true, writeError: null, ...none }
      // The remote folder: remembered per Coder workspace, else asked once (default ~/coder-<ws>).
      const key = `${safeHost}/${workspaceId}`
      const folders = await readFolders(orca)
      let folder = folders[key] ?? null
      if (request.folder !== undefined) {
        const fallback = `~/${projectFolderName(workspace.name)}`
        const wanted = request.folder.trim() || fallback
        const resolved = await resolveRemoteFolder(alias, wanted, wanted === fallback || request.create === true)
        if ('missing' in resolved) return { ...done, confirmCreate: wanted }
        folder = resolved.path
        await orca.storage.set('folders', { ...folders, [key]: folder })
      }
      if (!folder) {
        return { ...done, choose: { alias, suggested: `~/${projectFolderName(workspace.name)}` } }
      }
      let orcaHost = await findOrcaHost(written.aliases)
      if (orcaHost.kind === 'disconnected') {
        progress('project')
        if (await connectTarget(orcaHost.hostId)) orcaHost = await waitForServer(written.aliases)
      }
      if (orcaHost.kind !== 'server') {
        // No terminal while the person connects: the panel shows this step and polls target.state.
        return { ...done, folder, guide: { aliases: written.aliases, step: connectStep(orcaHost, alias) } }
      }
      progress('project')
      const project = await ensureRemoteProject(orcaHost.server, folder)
      orca.log(`${project.added ? 'Added' : 'Found'} project ${project.path} on ${orcaHost.name}.`)
      return { ...done, folder, project }
    } catch (error) {
      throw fail(error, token)
    }
  })
}
