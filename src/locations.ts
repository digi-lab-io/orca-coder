import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PluginError } from './errors'

const MARKER = 'coder-remote.marker'

let nonce: string | null = null
let cachedDir: string | null = null

export function pluginRootFrom(metaUrl: string): string {
  let dir = dirname(fileURLToPath(metaUrl))
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'orca-plugin.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  if (existsSync(join(process.cwd(), 'orca-plugin.json'))) return process.cwd()
  throw new PluginError('action_failed', 'Could not find orca-plugin.json above the worker.')
}

type StorageWriter = {
  set(key: string, value: string): Promise<unknown>
}

/**
 * Plugin JSON storage cannot hold the CLI binary. Find the data directory by writing a
 * process-local nonce and scanning plugins-data star.coder-remote/storage.json for it.
 * Tests set CODER_ORCA_DATA_DIR and skip the scan.
 */
export async function pluginDataDir(storage: StorageWriter): Promise<string> {
  const override = process.env.CODER_ORCA_DATA_DIR
  if (override) return override
  if (cachedDir) return cachedDir
  if (!nonce) nonce = randomBytes(16).toString('hex')
  await storage.set(MARKER, nonce)
  const root = process.env.ORCA_USER_DATA_PATH
  if (!root) {
    throw new PluginError(
      'action_failed',
      'Orca did not set ORCA_USER_DATA_PATH, so the CLI cannot be stored.'
    )
  }
  const base = join(root, 'plugins-data')
  let names: string[]
  try {
    names = await readdir(base)
  } catch {
    throw new PluginError('action_failed', 'Could not find this plugin data directory.')
  }
  for (const name of names) {
    if (!name.endsWith('.coder-remote')) continue
    try {
      const parsed = JSON.parse(await readFile(join(base, name, 'storage.json'), 'utf8')) as unknown
      if (storageHasMarker(parsed, nonce)) {
        cachedDir = join(base, name)
        return cachedDir
      }
    } catch {
      // Another install's file, or not JSON yet.
    }
  }
  throw new PluginError('action_failed', 'Could not find this plugin data directory.')
}

function storageHasMarker(parsed: unknown, value: string): boolean {
  if (!parsed || typeof parsed !== 'object') return false
  const record = parsed as Record<string, unknown>
  if (record[MARKER] === value) return true
  const nested = record.entries ?? record.values ?? record.data
  return !!nested && typeof nested === 'object' && (nested as Record<string, unknown>)[MARKER] === value
}

export function deploymentPaths(dataDir: string, safeHost: string, binName: string): {
  binaryPath: string
  configDir: string
  networkDir: string
} {
  return {
    binaryPath: join(dataDir, 'bin', safeHost, binName),
    configDir: join(dataDir, 'cli', safeHost),
    networkDir: join(dataDir, 'net')
  }
}
