// Orca starts this worker on the first plugin.request. Sessions stay in secrets, and the
// CLI binary stays in the plugin data directory, never in the repo or in a request body.
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'

import type { JsonValue, OrcaWorkerApi } from 'orca/worker'

import { ensureCli, loginCli, logoutCli } from './cli'
import { fetchCurrentUser, fetchWorkspace, fetchWorkspaces, startWorkspace } from './coder'
import { hostMethodNote, sshSteps } from './copy'
import { errorMessage, PluginError, redact } from './errors'
import { deploymentPaths, pluginDataDir, pluginRootFrom } from './locations'
import { binaryName } from './platform'
import type { DeploymentInfo, WorkspaceInfo } from './protocol'
import { hostBlock, hostNames, proxyCommand } from './ssh-block'
import { sshConfigPath, stripHostBlocks, writeHostBlock } from './ssh-file'
import { parseDeployment } from './url'

type Deployment = { url: string; safeHost: string; username: string }

const HOST_METHODS = ['ssh.addTarget', 'ssh.import', 'ssh.add', 'host.add'] as const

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

function detectHostMethod(orca: OrcaWorkerApi): string | null {
  for (const name of HOST_METHODS) {
    try {
      if (orca.host.has(name)) return name
    } catch {
      // Names only. The authoring guide has no parameters for these methods, so they are not called.
    }
  }
  return null
}

function publicWorkspace(workspace: { id: string; name: string; owner: string; status: string }): WorkspaceInfo {
  return { id: workspace.id, name: workspace.name, owner: workspace.owner, status: workspace.status }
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

  orca.panels.handle('workspace.start', async ({ safeHost, workspaceId }, context) => {
    const deployment = findDeployment(await readDeployments(orca), safeHost)
    const token = await requireToken(orca, safeHost)
    try {
      const status = await startWorkspace(deployment.url, token, workspaceId, context.signal)
      orca.log(`Workspace ${workspaceId} on ${safeHost} is ${status}.`)
      return { status }
    } catch (error) {
      throw fail(error, token)
    }
  })

  orca.panels.handle('ssh.register', async ({ safeHost, workspaceId }, context) => {
    const deployment = findDeployment(await readDeployments(orca), safeHost)
    const token = await requireToken(orca, safeHost)
    try {
      const workspace = await fetchWorkspace(deployment.url, token, workspaceId, context.signal)
      if (workspace.status !== 'running') {
        throw new PluginError('action_failed', 'Start the workspace before registering an SSH host.')
      }
      const paths = await ensureCli({
        dataDir: await pluginDataDir(orca.storage),
        safeHost,
        origin: deployment.url,
        token,
        pluginRoot: pluginRootFrom(import.meta.url),
        signal: context.signal,
        onProgress: (phase) => orca.panels.post('binary.progress', { safeHost, phase })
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
      let written = true
      let writeError: string | null = null
      try {
        await writeHostBlock(configPath, names.alias, block)
      } catch (error) {
        written = false
        writeError = errorMessage(error)
        orca.log(`Could not write the SSH config for ${names.alias}.`)
      }
      const hostMethod = detectHostMethod(orca)
      const note = hostMethod ? `${hostMethodNote(hostMethod)} ` : ''
      orca.log(`Registered SSH host ${names.alias}.`)
      return {
        hostAlias: names.alias,
        block,
        configPath,
        written,
        writeError,
        steps: `${note}${sshSteps(names.alias)}`,
        hostMethod
      }
    } catch (error) {
      throw fail(error, token)
    }
  })
}
