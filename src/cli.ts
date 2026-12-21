import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { fetchManual, type FetchLike } from './api'
import { fetchBuildVersion } from './coder'
import { PluginError, redact } from './errors'
import { deploymentPaths } from './locations'
import { binaryName, sameTriple, tripleText, versionAtLeast } from './platform'
import { verifyDetachedSignature } from './verify'

const MAX_BYTES = 200 * 1024 * 1024

export type CliResult = { stdout: string; stderr: string }

export class CliFailure extends Error {
  readonly stdout: string
  readonly stderr: string

  constructor(stdout: string, stderr: string) {
    super('The Coder CLI failed.')
    this.name = 'CliFailure'
    this.stdout = stdout
    this.stderr = stderr
  }
}

export type RunCli = (
  bin: string,
  args: readonly string[],
  env: Record<string, string>,
  signal?: AbortSignal
) => Promise<CliResult>

export function loginArgs(configDir: string, url: string): string[] {
  return ['--global-config', configDir, 'login', '--use-token-as-session', url]
}

export function logoutArgs(configDir: string): string[] {
  return ['--global-config', configDir, 'logout', '--yes']
}

/** Drop session variables so only `loginCli` puts the token in the environment. */
export function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue
    if (key === 'CODER_SESSION_TOKEN' || key === 'CODER_SESSION_TOKEN_FILE') continue
    env[key] = value
  }
  return { ...env, ...extra }
}

export function execFileText(
  file: string,
  args: readonly string[],
  env: Record<string, string>,
  signal?: AbortSignal,
  timeoutMs = 60_000
): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env, signal, timeout: timeoutMs, windowsHide: true, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (signal?.aborted) {
        reject(new PluginError('action_failed', 'Cancelled.'))
        return
      }
      const out = stdout ?? error?.stdout ?? ''
      const err = stderr ?? error?.stderr ?? ''
      if (error) {
        reject(new CliFailure(out, err))
        return
      }
      resolve({ stdout: out, stderr: err })
    })
  })
}

export async function loginCli(options: {
  bin: string
  configDir: string
  url: string
  token: string
  signal?: AbortSignal
  run?: RunCli
}): Promise<void> {
  const run = options.run ?? execFileText
  try {
    await run(
      options.bin,
      loginArgs(options.configDir, options.url),
      baseEnv({ CODER_SESSION_TOKEN: options.token }),
      options.signal
    )
  } catch (error) {
    if (error instanceof PluginError) throw error
    const detail = error instanceof CliFailure ? error.stderr : ''
    throw new PluginError(
      'action_failed',
      `Could not store the CLI session. ${redact(detail, options.token).slice(0, 400)}`.trim()
    )
  }
}

export async function logoutCli(options: {
  bin: string
  configDir: string
  signal?: AbortSignal
  run?: RunCli
}): Promise<void> {
  const run = options.run ?? execFileText
  await run(options.bin, logoutArgs(options.configDir), baseEnv(), options.signal)
}

async function readCliVersion(bin: string, run: RunCli, signal?: AbortSignal): Promise<string> {
  const configDir = join(tmpdir(), `coder-orca-version-${randomBytes(8).toString('hex')}`)
  await mkdir(configDir, { recursive: true, mode: 0o700 })
  try {
    const result = await run(bin, ['--global-config', configDir, 'version'], baseEnv(), signal)
    return `${result.stdout}\n${result.stderr}`
  } finally {
    await rm(configDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

function sha1(bytes: Uint8Array): string {
  return createHash('sha1').update(bytes).digest('hex')
}

async function readBytes(path: string): Promise<Uint8Array | null> {
  try {
    return await readFile(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

async function fetchSignature(options: {
  origin: string
  token: string
  name: string
  serverVersion: string
  signal?: AbortSignal
  fetchImpl?: FetchLike
}): Promise<string> {
  const primary = `${options.origin}/bin/${options.name}.v2.asc`
  const first = await fetchManual(primary, {
    origin: options.origin,
    token: options.token,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    headers: { Accept: 'application/pgp-signature, text/plain;q=0.9, */*;q=0.1' }
  })
  if (first.status === 200) return first.text()
  if (first.status !== 404) {
    throw new PluginError(
      'action_failed',
      `Could not download the CLI signature (${first.status}). The binary was not kept.`
    )
  }
  const triple = tripleText(options.serverVersion)
  if (!triple) throw new PluginError('action_failed', 'Coder did not report a numeric version.')
  const fallback = `https://releases.coder.com/coder-cli/${triple}/${options.name}.v2.asc`
  const second = await fetchManual(fallback, {
    origin: options.origin,
    token: '',
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    headers: { Accept: 'application/pgp-signature, text/plain;q=0.9, */*;q=0.1' }
  })
  if (second.status !== 200) {
    throw new PluginError(
      'action_failed',
      `Coder did not publish a signature for this CLI (${second.status}). The binary was not kept.`
    )
  }
  return second.text()
}

async function installVerified(options: {
  binaryPath: string
  bytes: Uint8Array
  signature: string
  pluginRoot: string
  verify?: (binary: Uint8Array, signature: string) => Promise<void>
}): Promise<void> {
  const tmp = `${options.binaryPath}.download-${randomBytes(8).toString('hex')}`
  await mkdir(dirname(options.binaryPath), { recursive: true, mode: 0o700 })
  try {
    await writeFile(tmp, options.bytes, { mode: 0o755 })
    const verify =
      options.verify ??
      ((binary, signature) =>
        verifyDetachedSignature({ pluginRoot: options.pluginRoot, binary, armoredSignature: signature }))
    await verify(options.bytes, options.signature)
    await rename(tmp, options.binaryPath)
    await chmod(options.binaryPath, 0o755)
    await writeFile(`${options.binaryPath}.v2.asc`, options.signature, { mode: 0o644 })
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined)
    if (error instanceof PluginError) throw error
    throw new PluginError('action_failed', 'Could not save the verified CLI binary.')
  }
}

export async function ensureCli(options: {
  dataDir: string
  safeHost: string
  origin: string
  token: string
  pluginRoot: string
  signal?: AbortSignal
  fetchImpl?: FetchLike
  run?: RunCli
  verify?: (binary: Uint8Array, signature: string) => Promise<void>
  onProgress?: (phase: 'download' | 'verify') => void
}): Promise<{ binaryPath: string; configDir: string; networkDir: string }> {
  const name = binaryName()
  const paths = deploymentPaths(options.dataDir, options.safeHost, name)
  await mkdir(dirname(paths.binaryPath), { recursive: true, mode: 0o700 })
  await mkdir(paths.configDir, { recursive: true, mode: 0o700 })
  await mkdir(paths.networkDir, { recursive: true, mode: 0o700 })

  const serverVersion = await fetchBuildVersion(options.origin, options.token, options.signal, options.fetchImpl)
  if (!versionAtLeast(serverVersion)) {
    throw new PluginError(
      'action_failed',
      `This plugin needs Coder 2.29.0 or newer. The deployment reported ${serverVersion}.`
    )
  }
  const wanted = tripleText(serverVersion)
  if (!wanted) throw new PluginError('action_failed', 'Coder did not report a numeric version.')

  const run = options.run ?? execFileText
  const markerPath = `${paths.binaryPath}.verified`
  const verifyBytes = async (bytes: Uint8Array, signature: string): Promise<void> => {
    if (options.verify) {
      await options.verify(bytes, signature)
      return
    }
    await verifyDetachedSignature({
      pluginRoot: options.pluginRoot,
      binary: bytes,
      armoredSignature: signature
    })
  }
  const dropExisting = async (): Promise<void> => {
    await rm(paths.binaryPath, { force: true }).catch(() => undefined)
    await rm(markerPath, { force: true }).catch(() => undefined)
  }

  let existing = await readBytes(paths.binaryPath)
  if (existing) {
    const saved = await readBytes(`${paths.binaryPath}.v2.asc`)
    let trusted = false
    if (saved) {
      try {
        await verifyBytes(existing, new TextDecoder().decode(saved))
        trusted = true
      } catch {
        trusted = false
      }
    }
    if (!trusted) {
      await dropExisting()
      existing = null
    }
  }

  let localVersion = ''
  if (existing) {
    try {
      localVersion = await readCliVersion(paths.binaryPath, run, options.signal)
    } catch {
      localVersion = ''
    }
  }
  if (existing && sameTriple(localVersion, serverVersion)) {
    await writeFile(markerPath, wanted, { mode: 0o644 })
    return paths
  }

  const acceptSignature = async (bytes: Uint8Array): Promise<void> => {
    options.onProgress?.('verify')
    const signature = await fetchSignature({
      origin: options.origin,
      token: options.token,
      name,
      serverVersion,
      signal: options.signal,
      fetchImpl: options.fetchImpl
    })
    await installVerified({
      binaryPath: paths.binaryPath,
      bytes,
      signature,
      pluginRoot: options.pluginRoot,
      verify: options.verify
    })
  }

  options.onProgress?.('download')
  const headers: Record<string, string> = { Accept: 'application/octet-stream' }
  if (existing) headers['If-None-Match'] = `"${sha1(existing)}"`
  const response = await fetchManual(`${options.origin}/bin/${name}`, {
    origin: options.origin,
    token: options.token,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
    headers
  })
  if (response.status === 304) {
    if (!existing) throw new PluginError('action_failed', 'Coder said the CLI was unchanged, but no copy is stored.')
    try {
      await acceptSignature(existing)
    } catch (error) {
      await dropExisting()
      throw error
    }
  } else if (response.status === 404) {
    throw new PluginError('action_failed', `Coder has no CLI binary named ${name} for this computer.`)
  } else if (response.status !== 200) {
    throw new PluginError('action_failed', `Could not download the Coder CLI (${response.status}).`)
  } else {
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES) {
      throw new PluginError('action_failed', 'The Coder CLI download was empty or larger than 200 MiB.')
    }
    await acceptSignature(bytes)
  }

  const discardBinary = async (): Promise<void> => {
    await rm(paths.binaryPath, { force: true }).catch(() => undefined)
    await rm(`${paths.binaryPath}.v2.asc`, { force: true }).catch(() => undefined)
  }
  let installed = ''
  try {
    installed = await readCliVersion(paths.binaryPath, run, options.signal)
  } catch (error) {
    await discardBinary()
    if (error instanceof PluginError) throw error
    throw new PluginError('action_failed', 'The downloaded file does not run as the Coder CLI.')
  }
  if (!sameTriple(installed, serverVersion)) {
    await discardBinary()
    throw new PluginError('action_failed', 'The downloaded CLI version does not match the deployment.')
  }
  await writeFile(markerPath, wanted, { mode: 0o644 })
  return paths
}
