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

/**
 * `aliases` go on the `Host` line (what Orca and `ssh` show); `hostName` is the long
 * `coder-orca.<deployment>--<owner>--<workspace>` name the Coder CLI resolves through `%h`.
 */
export function hostBlock(input: { aliases: string[]; hostName: string; proxy: string; platform?: string }): string {
  for (const name of [...input.aliases, input.hostName]) {
    if (!ALIAS.test(name) || /[*?!]/.test(name)) {
      throw new PluginError('action_failed', 'The SSH host name contains a character Orca will not import.')
    }
  }
  if (input.aliases.length === 0) throw new PluginError('action_failed', 'The SSH host has no name.')
  if (/[\r\n\0]/.test(input.proxy)) {
    throw new PluginError('action_failed', 'The ProxyCommand contains a newline.')
  }
  const options: Record<string, string> = {
    ConnectTimeout: '0',
    HostName: input.hostName,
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
  return [`Host ${input.aliases.join(' ')}`, ...lines].join('\n')
}

/** The `Host` line names of the marked block for `hostName`, and every other `Host` name in the file. */
export function hostLineNames(raw: string, hostName: string): { own: string[]; taken: Set<string> } {
  const { start, end } = blockMarkers(hostName)
  const own: string[] = []
  const taken = new Set<string>()
  let inside = false
  for (const line of raw.split('\n')) {
    if (line === start) inside = true
    else if (line === end) inside = false
    const match = /^\s*host\s+(.+)$/i.exec(line)
    if (!match) continue
    const names = match[1].trim().split(/\s+/)
    if (inside) own.push(...names)
    else for (const name of names) taken.add(name.toLowerCase())
  }
  return { own, taken }
}

/**
 * A short, readable `Host` name: `coder-<workspace>`, then `coder-<owner>-<workspace>`, then with
 * the deployment added, and the long name only if all of those are taken by other entries.
 * A block written before short names existed keeps its long name as a second name, so Orca
 * SSH targets imported under it keep connecting.
 */
export function chooseAliases(
  raw: string,
  input: { hostName: string; owner: string; workspace: string; safeHost: string }
): string[] {
  const { own, taken } = hostLineNames(raw, input.hostName)
  const deployment = input.safeHost.replace(/[_:]+/g, '-').replace(/-+$/, '')
  const candidates = [
    `coder-${input.workspace}`,
    `coder-${input.owner}-${input.workspace}`,
    `coder-${input.owner}-${input.workspace}-${deployment}`
  ]
  const previous = own.find((name) => name !== input.hostName && candidates.includes(name))
  const short =
    (previous && !taken.has(previous.toLowerCase()) ? previous : undefined) ??
    candidates.find((name) => ALIAS.test(name) && !taken.has(name.toLowerCase())) ??
    input.hostName
  const keepLong = short !== input.hostName && own.includes(input.hostName)
  return keepLong ? [short, input.hostName] : [short]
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

/** The marked blocks whose host name starts with `hostPrefix`: each long name and its Host line names. */
export function markedHosts(raw: string, hostPrefix: string): { hostName: string; aliases: string[] }[] {
  const start = `# --- START CODER ORCA ${hostPrefix}`
  const found: { hostName: string; aliases: string[] }[] = []
  for (const line of raw.split('\n')) {
    if (!line.startsWith(start) || !line.endsWith(' ---')) continue
    const hostName = line.slice('# --- START CODER ORCA '.length, -' ---'.length)
    if (ALIAS.test(hostName)) found.push({ hostName, aliases: hostLineNames(raw, hostName).own })
  }
  return found
}

/** Removes exactly the marked block for `hostName` (not one whose name merely starts with it). */
export function removeMarkedBlock(raw: string, hostName: string): string {
  const { start, end } = blockMarkers(hostName)
  const lines = raw.split('\n')
  const from = lines.indexOf(start)
  if (from === -1) return raw
  let to = lines.indexOf(end, from + 1)
  if (to === -1) to = from
  return [...lines.slice(0, from), ...lines.slice(to + 1)].join('\n').replace(/\n{3,}/g, '\n\n')
}
