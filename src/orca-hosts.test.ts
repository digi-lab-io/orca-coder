import { assert, test } from 'orca/testing'

import { removeFromOrca, connectTarget, browseRemote, createRemoteFolder, parseListing, remoteShellPath, resolveRemoteFolder, ensureRemoteProject, findOrcaHost, orcaCli, orcaHostFrom, projectFolderName, type Run } from './orca-hosts'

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

test('turns a typed folder into a safe remote path and refuses anything that could expand', () => {
  assert.equal(remoteShellPath('~'), '$HOME')
  assert.equal(remoteShellPath('~/coder-test/'), '$HOME/coder-test')
  assert.equal(remoteShellPath(' /home/coder/myrepo '), '/home/coder/myrepo')
  for (const bad of ['~/a b', '~/$(rm -rf ~)', '../etc', '~/x/../..', 'relative', '~/a"b', '~root/x', '/a;b']) {
    assert.throws(() => remoteShellPath(bad), /letters, digits/)
  }
  assert.equal(projectFolderName('my-ws'), 'coder-my-ws')
})

test('resolves an existing folder, reports a missing one, and creates only when asked', async () => {
  const seen: string[] = []
  const ssh = (stdout: string): Run => async (_file, args) => {
    seen.push(args[1])
    return { stdout }
  }
  assert.deepEqual(await resolveRemoteFolder('coder-test', '~/myrepo', false, ssh('/home/coder/myrepo\n')), {
    path: '/home/coder/myrepo'
  })
  assert.match(seen[0], /^p="\$HOME\/myrepo"; if \[ -d "\$p" \]; then cd "\$p" && pwd -P; else echo __missing__; fi$/)
  assert.deepEqual(await resolveRemoteFolder('coder-test', '~/new', false, ssh('__missing__')), { missing: true })
  await resolveRemoteFolder('coder-test', '~/new', true, ssh('/home/coder/new'))
  assert.match(seen[2], /mkdir -p "\$p"/)
  await assert.rejects(() => resolveRemoteFolder('coder-test', '~/x', false, ssh('/home/../etc')), /did not report/)
})

test('parses one folder level: git first, odd names skipped and counted', () => {
  const listing = parseListing('/home/coder\n/home/coder/wrk\ndir notes\ngit myrepo\tmain\ndir *\ndir has space\ngit api\t\ndir .\ngit odd\tx;y\n')
  assert.deepEqual(listing, {
    home: '/home/coder',
    path: '/home/coder/wrk',
    entries: [
      { name: 'api', git: true },
      { name: 'myrepo', git: true, branch: 'main' },
      { name: 'odd', git: true },
      { name: 'notes', git: false }
    ],
    skipped: 1
  })
  assert.throws(() => parseListing('garbage'), /could not read/)
})

test('browses read-only, hidden folders only on request, and names a permission error', async () => {
  const scripts: string[] = []
  const ok: Run = async (_file, args) => {
    scripts.push(args[1])
    return { stdout: '/home/coder\n/home/coder\ndir .config\ndir wrk\n' }
  }
  await browseRemote('coder-test', '~', false, ok)
  await browseRemote('coder-test', '/home/coder', true, ok)
  assert.match(scripts[0], /^cd "\$HOME" \|\| exit 3;/)
  assert.match(scripts[0], /for d in \*\/; do/)
  assert.match(scripts[1], /for d in \*\/ \.\*\/; do/)
  assert.equal(scripts.some((script) => /mkdir|rm |>/.test(script.replace('2>', ''))), false)
  const denied: Run = async () => {
    throw Object.assign(new Error('exit 3'), { stderr: 'sh: cd: /root: Permission denied' })
  }
  await assert.rejects(() => browseRemote('coder-test', '/root', false, denied), /Permission denied: \/root/)
  await assert.rejects(() => browseRemote('coder-test', '~/$(x)', false, ok), /letters, digits/)
})

test('creates a folder only with a plain name, and returns its absolute path', async () => {
  let script = ''
  const path = await createRemoteFolder('coder-test', '~/wrk', 'new-repo', async (_file, args) => {
    script = args[1]
    return { stdout: '/home/coder/wrk/new-repo\n' }
  })
  assert.equal(path, '/home/coder/wrk/new-repo')
  assert.equal(script, 'cd "$HOME/wrk" && mkdir -p -- "new-repo" && cd -- "new-repo" && pwd -P')
  for (const bad of ['..', 'a/b', 'a b', '$(x)', '']) {
    await assert.rejects(() => createRemoteFolder('coder-test', '~', bad, async () => ({ stdout: '' })), /folder name/)
  }
})


test('a failing CLI is no target; a refused add or a failed mkdir is an error', async () => {
  const failing: Run = async () => {
    throw new Error('orca: command not found')
  }
  assert.deepEqual(await findOrcaHost(aliases, failing), { kind: 'none' })
  const refused: Run = async () => ({ stdout: JSON.stringify({ ok: false, error: { message: 'no' } }) })
  await assert.rejects(() => ensureRemoteProject('coder-xyz', '/home/coder', refused), /no/)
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
