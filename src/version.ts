// The one version number lives in orca-plugin.json. The host API does not expose the manifest,
// so the worker reads it once at load.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { pluginRootFrom } from './locations'

export function manifestVersion(root: string): string {
  try {
    const version = (JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8')) as { version?: unknown }).version
    return typeof version === 'string' ? version : 'unknown'
  } catch {
    return 'unknown'
  }
}

export const VERSION = manifestVersion(pluginRootFrom(import.meta.url))
