import { assert, test } from 'orca/testing'

import { removeFromOrca, connectTarget, ensureRemoteFolder, ensureRemoteProject, findOrcaHost, orcaCli, orcaHostFrom, projectFolderName, type Run } from './orca-hosts'

// Shapes of the orca CLI's --json answers on Orca 1.4.316 (trimmed).
const hosts = (connected: boolean, server: boolean) => ({
  hosts: [
    { kind: 'local', name: 'this machine', id: 'local' },
    { kind: 'ssh', name: 'coder-xyz', id: 'ssh-1', connected },
    { kind: 'ssh', name: 'coder-test', id: 'ssh-2', connected: true },
    ...(server ? [{ kind: 'environment', name: 'coder-xyz', id: 'env-1' }] : [])
  ]
})
const aliases = ['coder-xyz', 'coder-orca.http_localhost_3000--admin--xyz']

test('tells apart no target, not connected, no Orca server, and ready', () => {
  assert.deepEqual(orcaHostFrom(hosts(true, true), ['coder-dev']), { kind: 'none' })
  assert.deepEqual(orcaHostFrom(hosts(false, false), aliases), { kind: 'disconnected', name: 'coder-xyz', hostId: 'ssh-1' })
  assert.deepEqual(orcaHostFrom(hosts(true, false), aliases), { kind: 'no-server', name: 'coder-xyz' })
  assert.deepEqual(orcaHostFrom(hosts(true, true), ['CODER-XYZ']), { kind: 'server', name: 'coder-xyz', server: 'coder-xyz' })
})

function cli(answers: Record<string, unknown>, calls: string[][]): Run {
  return async (_file, args) => {
    calls.push([...args])
    const key = args.slice(0, 2).join(' ')
    if (!(key in answers)) throw new Error(`unexpected ${key}`)
    return { stdout: JSON.stringify({ ok: true, result: answers[key] }) }
  }
}

test('reuses the coder-<workspace> project and leaves other projects alone', async () => {
  const calls: string[][] = []
  const run = cli(
    {
      'repo list': {
        repos: [
          { displayName: 'coder', path: '/home/coder' },
          { displayName: 'coder-xyz', path: '/home/coder/coder-xyz' }
        ]
      }
    },
    calls
  )
  const project = await ensureRemoteProject('coder-xyz', '/home/coder/coder-xyz', run)
  assert.deepEqual(project, { name: 'coder-xyz', path: '/home/coder/coder-xyz', added: false })
  assert.deepEqual(calls, [['repo', 'list', '--environment', 'coder-xyz', '--json']])
})

test('adds coder-<workspace> when only another project exists on the server', async () => {
  const calls: string[][] = []
  const run = cli(
    {
      'repo list': { repos: [{ displayName: 'coder', path: '/home/coder' }] },
      'repo add': { repo: { displayName: 'coder-xyz', path: '/home/coder/coder-xyz' } }
    },
    calls
  )
  const project = await ensureRemoteProject('coder-xyz', '/home/coder/coder-xyz', run)
  assert.deepEqual(project, { name: 'coder-xyz', path: '/home/coder/coder-xyz', added: true })
  assert.deepEqual(calls[1], ['repo', 'add', '--environment', 'coder-xyz', '--path', '/home/coder/coder-xyz', '--kind', 'folder', '--json'])
})

test('creates $HOME/coder-<workspace> over the SSH alias with mkdir -p', async () => {
  const seen: string[][] = []
  const path = await ensureRemoteFolder('coder-test', 'test', async (file, args) => {
    seen.push([file, ...args])
    return { stdout: '/home/coder/coder-test' }
  })
  assert.equal(path, '/home/coder/coder-test')
  assert.deepEqual(seen, [['ssh', 'coder-test', 'mkdir -p "$HOME/coder-test" && printf %s "$HOME/coder-test"']])
  assert.equal(projectFolderName('my-ws'), 'coder-my-ws')
  assert.throws(() => projectFolderName('a b;rm'), /folder name/)
  await assert.rejects(() => ensureRemoteFolder('coder-test', 'test', async () => ({ stdout: '/home/coder' })), /coder-test/)
})

test('a failing CLI is no target; a refused add or a failed mkdir is an error', async () => {
  const failing: Run = async () => {
    throw new Error('orca: command not found')
  }
  assert.deepEqual(await findOrcaHost(aliases, failing), { kind: 'none' })
  const refused: Run = async () => ({ stdout: JSON.stringify({ ok: false, error: { message: 'no' } }) })
  await assert.rejects(() => ensureRemoteProject('coder-xyz', '/home/coder', refused), /no/)
  await assert.rejects(() => ensureRemoteFolder('coder-xyz', 'xyz', failing), /command not found/)
  assert.equal(orcaCli({ ORCA_CLI_COMMAND: '/x/orca' }), '/x/orca')
})

test('connects through orca host connect when Orca has it, and is false when it does not', async () => {
  const calls: string[][] = []
  const ok: Run = async (_file, args) => {
    calls.push([...args])
    return { stdout: JSON.stringify({ ok: true, result: { connected: { status: 'connected' } } }) }
  }
  assert.equal(await connectTarget('ssh-1', ok), true)
  assert.deepEqual(calls[0], ['host', 'connect', '--host', 'ssh:ssh-1', '--json'])
  const unknown: Run = async () => ({
    stdout: JSON.stringify({ ok: false, error: { code: 'invalid_argument', message: 'Unknown command: host connect' } })
  })
  assert.equal(await connectTarget('ssh-1', unknown), false)
  const failed: Run = async () => ({ stdout: JSON.stringify({ ok: true, result: { connected: { status: 'error' } } }) })
  assert.equal(await connectTarget('ssh:ssh-1', failed), false)
})

test('Remove from Orca forgets the server and removes the target with exactly that name', async () => {
  const calls: string[][] = []
  const run: Run = async (_file, args) => {
    calls.push([...args])
    const key = args.slice(0, 2).join(' ')
    const answers: Record<string, unknown> = {
      'environment list': { environments: [{ name: 'coder-rm' }, { name: 'coder-rm2' }] },
      'host list': {
        hosts: [
          { kind: 'ssh', name: 'coder-rm', id: 'ssh-7' },
          { kind: 'ssh', name: 'coder-rm2', id: 'ssh-8' },
          { kind: 'environment', name: 'coder-rm', id: 'env-7' }
        ]
      },
      'environment forget': { forgotten: true },
      'host rm': { removed: { id: 'ssh-7' } }
    }
    return { stdout: JSON.stringify({ ok: true, result: answers[key] }) }
  }
  const steps = await removeFromOrca('coder-rm', run)
  assert.deepEqual(steps.map((step) => [step.step, step.result]), [['Orca server', 'done'], ['SSH host', 'done']])
  assert.deepEqual(calls.filter((args) => args[1] === 'forget' || args[1] === 'rm'), [
    ['environment', 'forget', '--environment', 'coder-rm', '--yes', '--json'],
    ['host', 'rm', '--host', 'ssh:ssh-7', '--json']
  ])
  await assert.rejects(() => removeFromOrca('stcs_prod', run), /Only coder-/)
})

test('Remove from Orca skips what does not exist and reports a refused step', async () => {
  const run: Run = async (_file, args) => {
    const key = args.slice(0, 2).join(' ')
    if (key === 'host rm') return { stdout: JSON.stringify({ ok: false, error: { message: 'still connected' } }) }
    const answers: Record<string, unknown> = {
      'environment list': { environments: [] },
      'host list': { hosts: [{ kind: 'ssh', name: 'coder-rm', id: 'ssh-7' }] }
    }
    return { stdout: JSON.stringify({ ok: true, result: answers[key] }) }
  }
  const steps = await removeFromOrca('coder-rm', run)
  assert.deepEqual(steps, [
    { step: 'Orca server', result: 'skipped', detail: 'none' },
    { step: 'SSH host', result: 'failed', detail: 'still connected' }
  ])
})
