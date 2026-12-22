// Orca starts this worker on the first plugin.request. Sessions stay in secrets, and the
// CLI binary stays in the plugin data directory, never in the repo or in a request body.
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { JsonValue, OrcaWorkerApi } from 'orca/worker'

import { ensureCli, loginCli, logoutCli } from './cli'
import { fetchCurrentUser, fetchWorkspace, fetchWorkspaces, startWorkspace } from './coder'
import { errorMessage, PluginError, redact } from './errors'
import { deploymentPaths, pluginDataDir, pluginRootFrom } from './locations'
import { binaryName } from './platform'
import type { DeploymentInfo, WorkspaceInfo } from './protocol'
import { hostBlock, hostNames, proxyCommand } from './ssh-block'
import { sshConfigPath, stripHostBlocks, writeHostBlock } from './ssh-file'
import { parseDeployment } from './url'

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

/** The Orca workspace the terminal opens in: the focused one, else the first one on this machine. */
async function terminalWorkspace(orca: OrcaWorkerApi): Promise<string> {
  const focused = await orca.host.call('workspace.readContext')
  if (focused?.workspaceId) return focused.workspaceId
  const { workspaces } = await orca.host.call('workspace.list')
  const local = workspaces.find((item) => item.hostId === 'local')
  if (local) return local.id
  throw new PluginError('action_failed', 'Open any workspace in Orca first. The Coder terminal opens there.')
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('state.get', async () => ({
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
    const deployments = (await readDeployments(orca)).filter((item) => item.safeHost !== safeHost)
    await writeDeployments(orca, deployments)
    await orca.secrets.delete(secretKey(safeHost))
    let warning: string | null = null
    try {
      await stripHostBlocks(sshConfigPath(), `coder-orca.${safeHost}--`)
    } catch (error) {
      warning = 'The deployment was removed, but its SSH host block is still in the SSH config.'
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

  orca.panels.handle('session.forget', async ({ safeHost }, context) => {
    const deployments = await readDeployments(orca)
    const deployment = findDeployment(deployments, safeHost)
    await orca.secrets.delete(secretKey(safeHost))
    deployment.username = ''
    await writeDeployments(orca, deployments)
    let warning: string | null = null
    try {
      const paths = deploymentPaths(await pluginDataDir(orca.storage), safeHost, binaryName())
      try {
        if (existsSync(paths.binaryPath)) {
          await logoutCli({ bin: paths.binaryPath, configDir: paths.configDir, signal: context.signal })
        }
      } catch (error) {
        warning = 'The saved session was removed. The CLI may still be signed in on this computer.'
        orca.log(`CLI logout failed for ${safeHost}: ${errorMessage(error)}`)
      }
      await rm(paths.configDir, { recursive: true, force: true })
    } catch (error) {
      warning ??= 'The saved session was removed. The CLI may still be signed in on this computer.'
      orca.log(`CLI logout failed for ${safeHost}: ${errorMessage(error)}`)
    }
    return { deployments: await withSessions(orca, deployments), warning }
  })

  orca.panels.handle('workspaces.list', async ({ safeHost }, context) => {
    const deployment = findDeployment(await readDeployments(orca), safeHost)
    const token = await requireToken(orca, safeHost)
    try {
      const workspaces = await fetchWorkspaces(deployment.url, token, context.signal)
      return { workspaces: workspaces.map(publicWorkspace) }
    } catch (error) {
      throw fail(error, token)
    }
  })

  orca.panels.handle('workspace.openInOrca', async ({ safeHost, workspaceId }, context) => {
    const deployment = findDeployment(await readDeployments(orca), safeHost)
    const token = await requireToken(orca, safeHost)
    const progress = (phase: 'start' | 'download' | 'verify' | 'terminal') =>
      orca.panels.post('open.progress', { safeHost, phase })
    try {
      // Fail before touching Coder when Orca has no workspace to put the terminal in.
      const target = await terminalWorkspace(orca)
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
      const block = hostBlock({
        hostAlias: names.alias,
        proxy: proxyCommand({
          binaryPath: paths.binaryPath,
          configDir: paths.configDir,
          networkDir: paths.networkDir,
          hostPrefix: names.prefix
        })
      })
      const configPath = sshConfigPath()
      try {
        await writeHostBlock(configPath, names.alias, block)
      } catch (error) {
        orca.log(`Could not write the SSH config for ${names.alias}.`)
        return { hostAlias: names.alias, block, configPath, written: false, writeError: errorMessage(error), terminalId: null }
      }
      progress('terminal')
      // The alias only holds [A-Za-z0-9_.:-] (hostNames checks it), so it needs no shell quoting.
      const { terminalId } = await orca.host.call('terminal.create', {
        workspaceId: target,
        title: `Coder: ${workspace.name}`,
        command: `ssh ${names.alias}`
      })
      if (orca.host.has('terminal.focus')) await orca.host.call('terminal.focus', { terminalId })
      orca.log(`Opened ${names.alias} in terminal ${terminalId}.`)
      return { hostAlias: names.alias, block, configPath, written: true, writeError: null, terminalId }
    } catch (error) {
      throw fail(error, token)
    }
  })
}
