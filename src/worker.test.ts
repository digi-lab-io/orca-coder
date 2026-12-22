import { existsSync, mkdtempSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'

import { binaryName } from './platform'
import { upsertMarkedBlock } from './ssh-block'
import * as main from './worker'
import { connectStep } from './worker'

const root = mkdtempSync(join(tmpdir(), 'coder-orca-worker-'))
const configPath = join(root, 'ssh-config')
const deployment = { url: 'https://dev.coder.com', safeHost: 'dev.coder.com', username: '' }

beforeEach(() => {
  process.env.CODER_ORCA_DATA_DIR = join(root, 'data')
  process.env.CODER_ORCA_SSH_CONFIG = configPath
})

function installFetch(fetchImpl: typeof fetch): () => void {
  const previous = globalThis.fetch
  globalThis.fetch = fetchImpl
  return () => {
    globalThis.fetch = previous
  }
}

test('session.check refuses before any network call when no secret is stored', async () => {
  let calls = 0
  const restore = installFetch(async () => {
    calls += 1
    throw new Error('network')
  })
  try {
    const host = mockHost({ storage: { deployments: [deployment] } })
    const worker = await mountWorker(main, { host })
    await assert.rejects(() => worker.request('session.check', { safeHost: 'dev.coder.com' }), /Sign in/)
    await assert.rejects(
      () => worker.request('workspace.openInOrca', { safeHost: 'dev.coder.com', workspaceId: 'w1' }),
      /Sign in/
    )
    assert.equal(calls, 0)
    await worker.deactivate()
  } finally {
    restore()
  }
})

test('session.check sends the token as a header and drops it when Coder rejects it', async () => {
  const restore = installFetch(async (input, init) => {
    assert.equal(String(input), 'https://dev.coder.com/api/v2/users/me')
    assert.equal(new Headers(init?.headers).get('Coder-Session-Token'), 'pasted-token')
    return new Response('denied pasted-token', { status: 401 })
  })
  try {
    const host = mockHost({
      storage: { deployments: [deployment] },
      secrets: { 'session:dev.coder.com': 'pasted-token' }
    })
    const worker = await mountWorker(main, { host })
    await assert.rejects(() => worker.request('session.check', { safeHost: 'dev.coder.com' }), (error: unknown) => {
      const message = error instanceof Error ? error.message : ''
      return message.includes('[redacted]') && !message.includes('pasted-token')
    })
    assert.equal(host.data().secrets['session:dev.coder.com'], undefined)
    assert.equal(worker.logs.some((line) => line.includes('pasted-token')), false)
    await worker.deactivate()
  } finally {
    restore()
  }
})

test('session.forget removes the CLI config directory when the binary is already gone', async () => {
  const configDir = join(root, 'data', 'cli', 'dev.coder.com')
  await mkdir(configDir, { recursive: true })
  await writeFile(join(configDir, 'session'), 'pasted-token')
  const host = mockHost({
    storage: { deployments: [{ ...deployment, username: 'ada' }] },
    secrets: { 'session:dev.coder.com': 'pasted-token' }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('session.forget', { safeHost: 'dev.coder.com' })
  assert.equal(result.warning, null)
  assert.equal(existsSync(configDir), false)
  assert.equal(host.data().secrets['session:dev.coder.com'], undefined)
  await worker.deactivate()
})

test('session.forget removes the CLI config directory when logout throws', async () => {
  const dataDir = join(root, 'data')
  const configDir = join(dataDir, 'cli', 'dev.coder.com')
  const binDir = join(dataDir, 'bin', 'dev.coder.com')
  await mkdir(configDir, { recursive: true })
  await mkdir(binDir, { recursive: true })
  await writeFile(join(binDir, binaryName()), 'not-a-binary\n')
  await writeFile(join(configDir, 'session'), 'pasted-token')
  const host = mockHost({
    storage: { deployments: [{ ...deployment, username: 'ada' }] },
    secrets: { 'session:dev.coder.com': 'pasted-token' }
  })
  const worker = await mountWorker(main, { host })
  const result = await worker.request('session.forget', { safeHost: 'dev.coder.com' })
  assert.match(result.warning ?? '', /signed in/)
  assert.equal(existsSync(configDir), false)
  await worker.deactivate()
})

test('deployment.add rejects a bad url without fetching', async () => {
  let calls = 0
  const restore = installFetch(async () => {
    calls += 1
    throw new Error('network')
  })
  try {
    const host = mockHost()
    const worker = await mountWorker(main, { host })
    await assert.rejects(
      () => worker.request('deployment.add', { url: 'https://user:pass@dev.coder.com' }),
      /username/
    )
    assert.equal(calls, 0)
    assert.deepEqual(host.data().storage.deployments, undefined)
    await worker.deactivate()
  } finally {
    restore()
  }
})

test('deployment.remove deletes the secret and the marked host block', async () => {
  const alias = 'coder-orca.dev.coder.com--ada--dev'
  await writeFile(configPath, upsertMarkedBlock('Host kept\n', alias, 'Host coder-block'), { mode: 0o600 })
  let calls = 0
  const restore = installFetch(async () => {
    calls += 1
    throw new Error('network')
  })
  try {
    const host = mockHost({
      storage: { deployments: [{ ...deployment, username: 'ada' }] },
      secrets: { 'session:dev.coder.com': 'pasted-token' }
    })
    const worker = await mountWorker(main, { host })
    const result = await worker.request('deployment.remove', { safeHost: 'dev.coder.com' })
    assert.deepEqual(result.deployments, [])
    assert.equal(host.data().secrets['session:dev.coder.com'], undefined)
    const written = await readFile(configPath, 'utf8')
    assert.equal(written.includes('Host coder-block'), false)
    assert.equal(written.includes('Host kept'), true)
    assert.equal(written.includes('pasted-token'), false)
    assert.equal(calls, 0)
    await worker.deactivate()
  } finally {
    restore()
  }
})

const signedInHost = (results: Record<string, unknown>) =>
  mockHost({
    storage: { deployments: [{ ...deployment, username: 'ada' }] },
    secrets: { 'session:dev.coder.com': 'pasted-token' },
    results
  })

test('workspace.openInOrca starts a stopped workspace and stops when it does not come up', async () => {
  const seen: string[] = []
  let gets = 0
  const workspace = (status: string) =>
    Response.json({ id: 'w1', name: 'dev', owner_name: 'ada', latest_build: { status, template_version_id: 'tv1' } })
  const restore = installFetch(async (input, init) => {
    const method = init?.method ?? 'GET'
    seen.push(`${method} ${new URL(String(input)).pathname}`)
    if (method === 'POST') return Response.json({ id: 'b1' }, { status: 201 })
    gets += 1
    return workspace(gets <= 2 ? 'stopped' : 'failed')
  })
  try {
    const host = signedInHost({
      'workspace.readContext': { workspaceId: 'orca-ws', branch: 'main', displayName: 'x', terminals: [] },
      'workspace.list': { workspaces: [{ id: 'orca-ws', kind: 'folder', name: 'x', path: '/x', branch: null, hostId: 'local' }], truncated: false }
    })
    const worker = await mountWorker(main, { host })
    await assert.rejects(
      () => worker.request('workspace.openInOrca', { safeHost: 'dev.coder.com', workspaceId: 'w1' }),
      /The workspace is failed/
    )
    assert.equal(seen.includes('POST /api/v2/workspaces/w1/builds'), true)
    assert.deepEqual(host.callsOf('terminal.create'), [])
    await worker.deactivate()
  } finally {
    restore()
  }
})

test('the connect step uses Orca labels, the exact host name, and the shortcut per platform', () => {
  const host = { kind: 'disconnected' as const, name: 'coder-test', hostId: 'ssh-1' }
  const mac =
    'Open Settings → SSH hosts and click Connect next to coder-test. If coder-test is not listed, click Restore removed hosts… there first. Then press ⌘N and pick coder-test under Run on.'
  assert.equal(connectStep(host, 'coder-test', 'darwin'), mac)
  assert.equal(connectStep({ kind: 'none' }, 'coder-test', 'darwin'), mac)
  assert.match(connectStep(host, 'coder-test', 'linux'), /Then press Ctrl\+N and pick coder-test under Run on\.$/)
  assert.match(connectStep({ kind: 'none' }, 'coder-test', 'win32'), /press Ctrl\+N/)
  assert.equal(connectStep({ kind: 'server', name: 'coder-test', server: 'coder-test' }, 'coder-test'), '')
})
