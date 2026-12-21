import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'

import { removeMarkedBlocks, upsertMarkedBlock } from './ssh-block'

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

export async function writeHostBlock(configPath: string, alias: string, block: string): Promise<void> {
  const raw = await readConfig(configPath)
  await replaceConfig(configPath, upsertMarkedBlock(raw, alias, block))
}

export async function stripHostBlocks(configPath: string, hostPrefix: string): Promise<void> {
  const raw = await readConfig(configPath)
  const next = removeMarkedBlocks(raw, hostPrefix)
  if (next === raw) return
  await replaceConfig(configPath, next)
}
