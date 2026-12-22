import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'

import { chooseAliases, hostBlock, markedHosts, removeMarkedBlock, removeMarkedBlocks, upsertMarkedBlock } from './ssh-block'

function errno(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : ''
}

export function sshConfigPath(): string {
  const override = process.env.CODER_ORCA_SSH_CONFIG
  if (override) return override
  if (process.platform === 'win32') return join(homedir(), '.ssh', 'config')
  try {
    return join(userInfo().homedir, '.ssh', 'config')
  } catch {
    return join(homedir(), '.ssh', 'config')
  }
}

async function readConfig(configPath: string): Promise<string> {
  try {
    return await readFile(configPath, 'utf8')
  } catch (error) {
    if (errno(error) === 'ENOENT') return ''
    throw error
  }
}

async function replaceConfig(configPath: string, next: string): Promise<void> {
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 })
  let mode = 0o600
  try {
    mode = (await stat(configPath)).mode & 0o777
  } catch (error) {
    if (errno(error) !== 'ENOENT') throw error
  }
  const tmp = `${configPath}.coder-orca-tmp`
  await writeFile(tmp, next, { mode })
  try {
    await rename(tmp, configPath)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
  await chmod(configPath, mode).catch(() => undefined)
}

/**
 * Write (or replace) the block for one workspace, picking its short `Host` name against the
 * file as it is now. The block is keyed by `hostName`, so an older block for the same
 * workspace is replaced, never duplicated. Returns the names and the block written.
 */
export async function writeWorkspaceHost(
  configPath: string,
  input: { hostName: string; owner: string; workspace: string; safeHost: string; proxy: string }
): Promise<{ aliases: string[]; block: string }> {
  const raw = await readConfig(configPath)
  const aliases = chooseAliases(raw, input)
  const block = hostBlock({ aliases, hostName: input.hostName, proxy: input.proxy })
  await replaceConfig(configPath, upsertMarkedBlock(raw, input.hostName, block))
  return { aliases, block }
}

export async function stripHostBlocks(configPath: string, hostPrefix: string): Promise<void> {
  const raw = await readConfig(configPath)
  const next = removeMarkedBlocks(raw, hostPrefix)
  if (next === raw) return
  await replaceConfig(configPath, next)
}

/**
 * Removes the plugin's own blocks (prefix `coder-orca.<deployment>--`) whose long host name is not
 * in `keep`, after copying the config to `<config>.coder-orca.bak`. Returns the short names removed.
 */
export async function removeGoneHosts(configPath: string, hostPrefix: string, keep: ReadonlySet<string>): Promise<string[]> {
  const raw = await readConfig(configPath)
  const gone = markedHosts(raw, hostPrefix).filter((host) => !keep.has(host.hostName))
  if (gone.length === 0) return []
  await writeFile(`${configPath}.coder-orca.bak`, raw, { mode: 0o600 })
  let next = raw
  for (const host of gone) next = removeMarkedBlock(next, host.hostName)
  await replaceConfig(configPath, next)
  return gone.map((host) => host.aliases[0] ?? host.hostName)
}

/** Removes the plugin's own block whose Host line names `alias`, after a backup. True if one was removed. */
export async function removeHostByAlias(configPath: string, alias: string): Promise<boolean> {
  const raw = await readConfig(configPath)
  const block = markedHosts(raw, 'coder-orca.').find((host) => host.aliases.includes(alias))
  if (!block) return false
  await writeFile(`${configPath}.coder-orca.bak`, raw, { mode: 0o600 })
  await replaceConfig(configPath, removeMarkedBlock(raw, block.hostName))
  return true
}
