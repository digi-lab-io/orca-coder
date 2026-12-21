import { PluginError } from './errors'
import { sshLabel } from './url'

const ALIAS = /^[A-Za-z0-9._:-]+$/

export function quoteArg(value: string): string {
  const normalized = value.replaceAll('\\', '/')
  if (/[\r\n\0"]/.test(normalized)) {
    throw new PluginError('action_failed', 'A path contains a character SSH cannot quote.')
  }
  return `"${normalized}"`
}

export function knownHostsFile(platform = process.platform): string {
  return platform === 'win32' ? 'NUL' : '/dev/null'
}

export function hostNames(safeHost: string, username: string, workspace: string): { alias: string; prefix: string } {
  if (!ALIAS.test(safeHost)) {
    throw new PluginError('action_failed', 'This deployment cannot be used as an SSH host.')
  }
  const owner = sshLabel(username, 'owner name')
  const name = sshLabel(workspace, 'workspace name')
  const prefix = `coder-orca.${safeHost}--`
  const alias = `${prefix}${owner}--${name}`
  if (!ALIAS.test(alias) || /[*?!]/.test(alias)) {
    throw new PluginError('action_failed', 'The SSH host name contains a character Orca will not import.')
  }
  return { alias, prefix }
}

/** The same ProxyCommand flags the VS Code extension writes, on one concrete host. */
export function proxyCommand(input: {
  binaryPath: string
  configDir: string
  networkDir: string
  hostPrefix: string
}): string {
  if (!ALIAS.test(input.hostPrefix)) {
    throw new PluginError('action_failed', 'The SSH host prefix is not safe to write.')
  }
  return [
    quoteArg(input.binaryPath),
    '--global-config',
    quoteArg(input.configDir),
    'ssh',
    '--stdio',
    '--usage-app=orca',
    '--disable-autostart',
    '--network-info-dir',
    quoteArg(input.networkDir),
    '--ssh-host-prefix',
    input.hostPrefix,
    '%h'
  ].join(' ')
}

export function hostBlock(input: { hostAlias: string; proxy: string; platform?: string }): string {
  if (!ALIAS.test(input.hostAlias) || /[*?!]/.test(input.hostAlias)) {
    throw new PluginError('action_failed', 'The SSH host name contains a character Orca will not import.')
  }
  if (/[\r\n\0]/.test(input.proxy)) {
    throw new PluginError('action_failed', 'The ProxyCommand contains a newline.')
  }
  const options: Record<string, string> = {
    ConnectTimeout: '0',
    HostName: input.hostAlias,
    LogLevel: 'ERROR',
    PermitLocalCommand: 'no',
    ProxyCommand: input.proxy,
    SendEnv: 'CODER_SSH_SESSION_TYPE',
    ServerAliveCountMax: '3',
    ServerAliveInterval: '10',
    StrictHostKeyChecking: 'no',
    UserKnownHostsFile: knownHostsFile(input.platform)
  }
  const lines = Object.keys(options)
    .sort()
    .map((key) => `  ${key} ${options[key]}`)
  return [`Host ${input.hostAlias}`, ...lines].join('\n')
}

export function blockMarkers(alias: string): { start: string; end: string } {
  if (!ALIAS.test(alias)) throw new PluginError('action_failed', 'The SSH host name is not safe to mark.')
  return {
    start: `# --- START CODER ORCA ${alias} ---`,
    end: `# --- END CODER ORCA ${alias} ---`
  }
}

export function upsertMarkedBlock(raw: string, alias: string, block: string): string {
  const { start, end } = blockMarkers(alias)
  const wrapped = `${start}\n${block}\n${end}`
  const lines = raw.split('\n')
  const startAt = lines.findIndex((line) => line === start)
  if (startAt === -1) {
    const trimmed = raw.replace(/\s*$/, '')
    return trimmed ? `${trimmed}\n\n${wrapped}\n` : `${wrapped}\n`
  }
  let endAt = lines.findIndex((line, index) => index > startAt && line === end)
  if (endAt === -1) endAt = lines.length - 1
  const next = [...lines.slice(0, startAt), ...wrapped.split('\n'), ...lines.slice(endAt + 1)]
  return `${next.join('\n').replace(/\s*$/, '')}\n`
}

/** Remove every marked block whose host starts with `hostPrefix` (includes the trailing `--`). */
export function removeMarkedBlocks(raw: string, hostPrefix: string): string {
  if (!ALIAS.test(hostPrefix)) return raw
  const start = `# --- START CODER ORCA ${hostPrefix}`
  const lines = raw.split('\n')
  const kept: string[] = []
  let skipping = false
  for (const line of lines) {
    if (!skipping && line.startsWith(start)) {
      skipping = true
      continue
    }
    if (skipping) {
      if (line.startsWith('# --- END CODER ORCA ')) skipping = false
      continue
    }
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n')
}
