import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { PluginError } from './errors'

type OpenPgp = {
  readKeys(options: { armoredKeys: string }): Promise<unknown[]>
  readSignature(options: { armoredSignature: string }): Promise<unknown>
  createMessage(options: { binary: Uint8Array }): Promise<unknown>
  verify(options: {
    message: unknown
    signature: unknown
    verificationKeys: unknown
    config?: { allowInsecureVerificationWithReformattedKeys?: boolean }
  }): Promise<{ signatures: Array<{ verified: Promise<boolean> }> }>
  sign?: (options: {
    message: unknown
    signingKeys: unknown
    detached?: boolean
    format?: string
  }) => Promise<string>
  generateKey?: (options: Record<string, unknown>) => Promise<unknown>
}

let cached: OpenPgp | null = null

export async function loadOpenPgp(pluginRoot: string): Promise<OpenPgp> {
  if (cached) return cached
  const href = pathToFileURL(join(pluginRoot, 'vendor/openpgp.min.mjs')).href
  cached = (await import(href)) as OpenPgp
  return cached
}

/** Fail closed. A missing or bad signature does not keep the binary. */
export async function verifyDetachedSignature(options: {
  pluginRoot: string
  binary: Uint8Array
  armoredSignature: string
  armoredPublicKey?: string
}): Promise<void> {
  const openpgp = await loadOpenPgp(options.pluginRoot)
  const armoredKey =
    options.armoredPublicKey ??
    (await readFile(join(options.pluginRoot, 'keys/coder-release.asc'), 'utf8'))
  let keys: unknown[]
  try {
    keys = await openpgp.readKeys({ armoredKeys: armoredKey })
  } catch {
    throw new PluginError('action_failed', 'Could not read the Coder release signing key.')
  }
  if (keys.length === 0) {
    throw new PluginError('action_failed', 'Could not read the Coder release signing key.')
  }
  try {
    const signature = await openpgp.readSignature({ armoredSignature: options.armoredSignature })
    const message = await openpgp.createMessage({ binary: options.binary })
    const result = await openpgp.verify({
      message,
      signature,
      verificationKeys: keys,
      config: { allowInsecureVerificationWithReformattedKeys: true }
    })
    const first = result.signatures[0]
    if (!first) throw new Error('no signature')
    await first.verified
  } catch (error) {
    if (error instanceof PluginError) throw error
    throw new PluginError(
      'action_failed',
      'The CLI signature does not match the Coder release key. The binary was not kept.'
    )
  }
}
