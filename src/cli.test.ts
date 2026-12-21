import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'

import { assert, test } from 'orca/testing'

import { ensureCli, loginArgs, loginCli, type RunCli } from './cli'
import { deploymentPaths } from './locations'
import { binaryName } from './platform'

test('login arguments never carry the session token', () => {
  const args = loginArgs('/tmp/cli/dev.coder.com', 'https://dev.coder.com')
  assert.deepEqual(args, [
    '--global-config',
    '/tmp/cli/dev.coder.com',
    'login',
    '--use-token-as-session',
    'https://dev.coder.com'
  ])
  assert.equal(args.join(' ').includes('pasted-token'), false)
})

test('login puts the token in the child environment only', async () => {
  let seenArgs: readonly string[] = []
  let seenToken = ''
  const run: RunCli = async (_bin, args, env) => {
    seenArgs = args
    seenToken = env.CODER_SESSION_TOKEN ?? ''
    return { stdout: '', stderr: '' }
  }
  await loginCli({
    bin: '/tmp/coder',
    configDir: '/tmp/cli',
    url: 'https://dev.coder.com',
    token: 'pasted-token',
    run
  })
  assert.equal(seenArgs.join(' ').includes('pasted-token'), false)
  assert.equal(seenToken, 'pasted-token')
})

test('downloads the CLI, asks the deployment for a signature, and keeps a verified file', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'coder-orca-cli-'))
  const name = binaryName()
  const body = new Uint8Array([1, 2, 3, 4])
  const requests: Array<{ url: string; token: string | null }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input)
    const token = new Headers(init?.headers).get('Coder-Session-Token')
    requests.push({ url, token })
    if (url.endsWith('/api/v2/buildinfo')) {
      return new Response(JSON.stringify({ version: 'v2.29.4' }), { status: 200 })
    }
    if (url.endsWith(`/bin/${name}`)) {
      return new Response(body, { status: 200 })
    }
    if (url.endsWith(`/bin/${name}.v2.asc`)) {
      return new Response('signature', { status: 200 })
    }
    return new Response('missing', { status: 404 })
  }
  let verified = false
  const paths = await ensureCli({
    dataDir,
    safeHost: 'dev.coder.com',
    origin: 'https://dev.coder.com',
    token: 'pasted-token',
    pluginRoot: '/plugin',
    fetchImpl,
    run: async () => ({ stdout: 'Coder v2.29.4', stderr: '' }),
    verify: async (bytes, signature) => {
      verified = true
      assert.deepEqual([...bytes], [...body])
      assert.equal(signature, 'signature')
    }
  })
  assert.equal(verified, true)
  assert.equal(await readFile(`${paths.binaryPath}.verified`, 'utf8'), '2.29.4')
  assert.equal(requests.some((item) => item.url.includes('releases.coder.com')), false)
  assert.equal(requests.every((item) => item.token === 'pasted-token' || item.token === null), true)
  const binaryRequest = requests.find((item) => item.url.endsWith(`/bin/${name}`))
  assert.equal(binaryRequest?.token, 'pasted-token')
  await rm(dataDir, { recursive: true, force: true })
})

test('falls back to releases.coder.com without the session token when the deployment has no signature', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'coder-orca-cli-'))
  const name = binaryName()
  const requests: Array<{ url: string; token: string | null }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input)
    requests.push({ url, token: new Headers(init?.headers).get('Coder-Session-Token') })
    if (url.endsWith('/api/v2/buildinfo')) return new Response(JSON.stringify({ version: 'v2.30.0' }), { status: 200 })
    if (url.endsWith(`/bin/${name}.v2.asc`)) return new Response('missing', { status: 404 })
    if (url === `https://releases.coder.com/coder-cli/2.30.0/${name}.v2.asc`) {
      return new Response('fallback-signature', { status: 200 })
    }
    if (url.endsWith(`/bin/${name}`)) return new Response(new Uint8Array([9]), { status: 200 })
    return new Response('no', { status: 500 })
  }
  await ensureCli({
    dataDir,
    safeHost: 'dev.coder.com',
    origin: 'https://dev.coder.com',
    token: 'pasted-token',
    pluginRoot: '/plugin',
    fetchImpl,
    run: async () => ({ stdout: 'v2.30.0', stderr: '' }),
    verify: async (_bytes, signature) => {
      assert.equal(signature, 'fallback-signature')
    }
  })
  const fallback = requests.find((item) => item.url.startsWith('https://releases.coder.com/'))
  assert.equal(fallback?.token, null)
  assert.equal(fallback?.url.includes('pasted-token'), false)
  await rm(dataDir, { recursive: true, force: true })
})

test('does not run an existing binary when only the .verified version matches', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'coder-orca-cli-'))
  const name = binaryName()
  const paths = deploymentPaths(dataDir, 'dev.coder.com', name)
  await mkdir(dirname(paths.binaryPath), { recursive: true })
  await writeFile(paths.binaryPath, new Uint8Array([7, 7, 7]))
  await writeFile(`${paths.binaryPath}.verified`, '2.29.4')
  const fresh = new Uint8Array([1, 2, 3, 4])
  let ranWithoutSignature = false
  let temps: string[] = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input)
    if (url.endsWith('/api/v2/buildinfo')) return new Response(JSON.stringify({ version: 'v2.29.4' }), { status: 200 })
    if (url.endsWith(`/bin/${name}.v2.asc`)) return new Response('signature', { status: 200 })
    if (url.endsWith(`/bin/${name}`)) return new Response(fresh, { status: 200 })
    return new Response('missing', { status: 404 })
  }
  await ensureCli({
    dataDir,
    safeHost: 'dev.coder.com',
    origin: 'https://dev.coder.com',
    token: 'pasted-token',
    pluginRoot: '/plugin',
    fetchImpl,
    run: async (bin) => {
      try {
        await readFile(`${bin}.v2.asc`, 'utf8')
      } catch {
        ranWithoutSignature = true
      }
      return { stdout: 'Coder v2.29.4', stderr: '' }
    },
    verify: async (bytes, signature) => {
      assert.equal(signature, 'signature')
      assert.deepEqual([...bytes], [...fresh])
      temps = (await readdir(dirname(paths.binaryPath))).filter((item) => item.includes('.download'))
      const onDisk = await readFile(join(dirname(paths.binaryPath), temps[0] ?? 'missing'))
      assert.deepEqual([...onDisk], [...bytes])
    }
  })
  assert.equal(ranWithoutSignature, false)
  assert.equal(temps.length, 1)
  assert.match(temps[0] ?? '', /\.download-[0-9a-f]{16}$/)
  await rm(dataDir, { recursive: true, force: true })
})

test('deletes an existing binary and its .verified marker when the signature check fails', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'coder-orca-cli-'))
  const name = binaryName()
  const paths = deploymentPaths(dataDir, 'dev.coder.com', name)
  await mkdir(dirname(paths.binaryPath), { recursive: true })
  await writeFile(paths.binaryPath, new Uint8Array([7, 7, 7]))
  await writeFile(`${paths.binaryPath}.verified`, '2.29.4')
  await writeFile(`${paths.binaryPath}.v2.asc`, 'saved-signature')
  let runs = 0
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input)
    if (url.endsWith('/api/v2/buildinfo')) return new Response(JSON.stringify({ version: 'v2.29.4' }), { status: 200 })
    if (url.endsWith(`/bin/${name}.v2.asc`)) return new Response('network-signature', { status: 200 })
    if (url.endsWith(`/bin/${name}`)) return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
    return new Response('no', { status: 500 })
  }
  await assert.rejects(
    () =>
      ensureCli({
        dataDir,
        safeHost: 'dev.coder.com',
        origin: 'https://dev.coder.com',
        token: 'pasted-token',
        pluginRoot: '/plugin',
        fetchImpl,
        run: async () => {
          runs += 1
          return { stdout: 'Coder v2.29.4', stderr: '' }
        },
        verify: async () => {
          throw new Error('bad signature')
        }
      }),
    /verified CLI|signature/
  )
  assert.equal(runs, 0)
  assert.equal(existsSync(paths.binaryPath), false)
  assert.equal(existsSync(`${paths.binaryPath}.verified`), false)
  await rm(dataDir, { recursive: true, force: true })
})
