import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { assert, test } from 'orca/testing'

import { chooseAliases, hostBlock, hostNames, proxyCommand, removeMarkedBlocks, upsertMarkedBlock } from './ssh-block'
import { writeWorkspaceHost } from './ssh-file'

const token = 'super-secret-token'

test('writes one concrete host and the VS Code ProxyCommand flags', () => {
  const names = hostNames('dev.coder.com', 'ada', 'my-workspace')
  const proxy = proxyCommand({
    binaryPath: '/Users/ada/Application Support/Orca/coder',
    configDir: '/Users/ada/Application Support/Orca/cli',
    networkDir: '/Users/ada/Application Support/Orca/net',
    hostPrefix: names.prefix
  })
  const block = hostBlock({ aliases: ['coder-my-workspace'], hostName: names.alias, proxy })
  assert.equal(block.split('\n')[0], 'Host coder-my-workspace')
  assert.equal(block.includes('*'), false)
  assert.equal(block.includes('?'), false)
  assert.equal(block.includes('!'), false)
  assert.equal(block.includes(token), false)
  assert.match(proxy, /^"\/Users\/ada\/Application Support\/Orca\/coder" --global-config "\/Users\/ada\/Application Support\/Orca\/cli" ssh --stdio --usage-app=orca --disable-autostart --network-info-dir "\/Users\/ada\/Application Support\/Orca\/net" --ssh-host-prefix coder-orca\.dev\.coder\.com-- %h$/)
  for (const option of [
    'ConnectTimeout 0',
    'HostName coder-orca.dev.coder.com--ada--my-workspace',
    'LogLevel ERROR',
    'PermitLocalCommand no',
    'SendEnv CODER_SSH_SESSION_TYPE',
    'ServerAliveCountMax 3',
    'ServerAliveInterval 10',
    'StrictHostKeyChecking no',
    'UserKnownHostsFile /dev/null'
  ]) {
    assert.equal(block.includes(`  ${option}`), true, option)
  }
  const keys = block
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(' ')[0])
  assert.deepEqual(keys, [...keys].sort())
})

test('uses NUL for known hosts on Windows', () => {
  const block = hostBlock({
    aliases: ['coder-dev'],
    hostName: 'coder-orca.dev.coder.com--ada--dev',
    proxy: '"C:/coder.exe" ssh --stdio %h',
    platform: 'win32'
  })
  assert.equal(block.includes('UserKnownHostsFile NUL'), true)
})

test('replaces one marked block and leaves another deployment alone', async () => {
  const alias = 'coder-orca.dev.coder.com--ada--dev'
  const other = 'coder-orca.other.example--ada--dev'
  const once = upsertMarkedBlock('Host kept\n', alias, 'Host one')
  const twice = upsertMarkedBlock(once, alias, 'Host two')
  assert.equal(twice.includes('Host one'), false)
  assert.equal(twice.includes('Host two'), true)
  assert.equal(twice.split('START CODER ORCA').length - 1, 1)
  const both = upsertMarkedBlock(twice, other, 'Host other')
  const stripped = removeMarkedBlocks(both, 'coder-orca.dev.coder.com--')
  assert.equal(stripped.includes('Host two'), false)
  assert.equal(stripped.includes('Host other'), true)

})

const long = 'coder-orca.http_localhost_3000--ada--dev'
const input = { hostName: long, owner: 'ada', workspace: 'dev', safeHost: 'http_localhost_3000' }

test('picks coder-<workspace> and widens it only on a collision', () => {
  assert.deepEqual(chooseAliases('', input), ['coder-dev'])
  assert.deepEqual(chooseAliases('Host coder-dev\n  HostName elsewhere\n', input), ['coder-ada-dev'])
  assert.deepEqual(chooseAliases('Host other CODER-DEV coder-ada-dev\n', input), ['coder-ada-dev-http-localhost-3000'])
  assert.deepEqual(
    chooseAliases('Host coder-dev coder-ada-dev coder-ada-dev-http-localhost-3000\n', input),
    [long]
  )
})

test('keeps its own short name on the next write, and the long name of an old block', () => {
  const ownShort = upsertMarkedBlock('Host coder-dev\n', long, 'Host coder-ada-dev\n  HostName x')
  assert.deepEqual(chooseAliases(ownShort, input), ['coder-ada-dev'])
  const oldStyle = upsertMarkedBlock('', long, `Host ${long}\n  HostName ${long}`)
  assert.deepEqual(chooseAliases(oldStyle, input), ['coder-dev', long])
})

test('replaces an old-style block in place, never twice, with HostName kept long', async () => {
  const dir = join(tmpdir(), `coder-orca-ssh-${Date.now()}`)
  const configPath = join(dir, 'config')
  await mkdir(dir, { mode: 0o700 })
  const old = upsertMarkedBlock('Host kept\n', long, `Host ${long}\n  HostName ${long}`)
  await writeFile(configPath, old, { mode: 0o600 })
  const proxy = `"/tmp/coder" ssh --stdio --ssh-host-prefix coder-orca.http_localhost_3000-- %h`
  const first = await writeWorkspaceHost(configPath, { ...input, proxy })
  const second = await writeWorkspaceHost(configPath, { ...input, proxy })
  assert.deepEqual(first.aliases, ['coder-dev', long])
  assert.deepEqual(second.aliases, first.aliases)
  const written = await readFile(configPath, 'utf8')
  assert.equal(written.split('START CODER ORCA').length - 1, 1)
  assert.equal(written.match(/^Host /gm)?.length, 2)
  assert.match(written, new RegExp(`Host coder-dev ${long.replaceAll('.', '\\.')}\n`))
  assert.match(written, new RegExp(`  HostName ${long.replaceAll('.', '\\.')}\n`))
  assert.equal(written.includes('Host kept'), true)
  assert.equal(configPath.includes('/.ssh/config'), false)
})

test('a fresh block gets only the short name', async () => {
  const dir = join(tmpdir(), `coder-orca-ssh-new-${Date.now()}`)
  const configPath = join(dir, 'config')
  await mkdir(dir, { mode: 0o700 })
  const result = await writeWorkspaceHost(configPath, { ...input, proxy: '"/tmp/coder" ssh --stdio %h' })
  assert.deepEqual(result.aliases, ['coder-dev'])
  assert.equal(result.block.split('\n')[0], 'Host coder-dev')
})

test('removes only the blocks of deleted workspaces, exactly by name, after a backup', async () => {
  const { removeGoneHosts } = await import('./ssh-file')
  const { removeMarkedBlock } = await import('./ssh-block')
  const dir = join(tmpdir(), `coder-orca-gone-${Date.now()}`)
  const configPath = join(dir, 'config')
  await mkdir(dir, { mode: 0o700 })
  const test = 'coder-orca.http_localhost_3000--admin--test'
  const test2 = 'coder-orca.http_localhost_3000--admin--test2'
  const other = 'coder-orca.other.example--admin--test'
  let raw = 'Host mine\n  HostName example.org\n'
  raw = upsertMarkedBlock(raw, test, `Host coder-test ${test}\n  HostName ${test}`)
  raw = upsertMarkedBlock(raw, test2, `Host coder-test2\n  HostName ${test2}`)
  raw = upsertMarkedBlock(raw, other, `Host coder-admin-test\n  HostName ${other}`)
  await writeFile(configPath, raw, { mode: 0o600 })
  assert.equal(removeMarkedBlock(raw, 'coder-orca.http_localhost_3000--admin--tes'), raw)

  const removed = await removeGoneHosts(configPath, 'coder-orca.http_localhost_3000--', new Set([test2]))
  assert.deepEqual(removed, ['coder-test'])
  const written = await readFile(configPath, 'utf8')
  assert.equal(written.includes(`START CODER ORCA ${test} `), false)
  assert.equal(written.includes(`START CODER ORCA ${test2} `), true)
  assert.equal(written.includes(`START CODER ORCA ${other} `), true)
  assert.equal(written.includes('Host mine'), true)
  assert.equal(await readFile(`${configPath}.coder-orca.bak`, 'utf8'), raw)
  assert.deepEqual(await removeGoneHosts(configPath, 'coder-orca.http_localhost_3000--', new Set([test2])), [])
})

test('removes the plugin block by its short Host name only', async () => {
  const { removeHostByAlias } = await import('./ssh-file')
  const dir = join(tmpdir(), `coder-orca-alias-${Date.now()}`)
  const configPath = join(dir, 'config')
  await mkdir(dir, { mode: 0o700 })
  const rm = 'coder-orca.http_localhost_3000--admin--rm'
  const rm2 = 'coder-orca.http_localhost_3000--admin--rm2'
  let raw = 'Host coder-rm-not-mine\n  HostName x\n'
  raw = upsertMarkedBlock(raw, rm, `Host coder-rm\n  HostName ${rm}`)
  raw = upsertMarkedBlock(raw, rm2, `Host coder-rm2\n  HostName ${rm2}`)
  await writeFile(configPath, raw, { mode: 0o600 })
  assert.equal(await removeHostByAlias(configPath, 'coder-rm'), true)
  const written = await readFile(configPath, 'utf8')
  assert.equal(written.includes(`START CODER ORCA ${rm} `), false)
  assert.equal(written.includes('Host coder-rm2'), true)
  assert.equal(written.includes('Host coder-rm-not-mine'), true)
  assert.equal(await removeHostByAlias(configPath, 'coder-rm'), false)
})
