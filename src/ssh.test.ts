import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { assert, test } from 'orca/testing'

import { hostBlock, hostNames, proxyCommand, removeMarkedBlocks, upsertMarkedBlock } from './ssh-block'
import { writeHostBlock } from './ssh-file'

const token = 'super-secret-token'

test('writes one concrete host and the VS Code ProxyCommand flags', () => {
  const names = hostNames('dev.coder.com', 'ada', 'my-workspace')
  const proxy = proxyCommand({
    binaryPath: '/Users/ada/Application Support/Orca/coder',
    configDir: '/Users/ada/Application Support/Orca/cli',
    networkDir: '/Users/ada/Application Support/Orca/net',
    hostPrefix: names.prefix
  })
  const block = hostBlock({ hostAlias: names.alias, proxy })
  assert.equal(block.split('\n')[0], 'Host coder-orca.dev.coder.com--ada--my-workspace')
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
    hostAlias: 'coder-orca.dev.coder.com--ada--dev',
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

  const dir = join(tmpdir(), `coder-orca-ssh-${Date.now()}`)
  const configPath = join(dir, 'config')
  await mkdir(dir, { mode: 0o700 })
  await writeFile(configPath, 'Host kept\n', { mode: 0o600 })
  await writeHostBlock(configPath, alias, 'Host file')
  await writeHostBlock(configPath, alias, 'Host file-2')
  const written = await readFile(configPath, 'utf8')
  assert.equal(written.includes('Host file\n'), false)
  assert.equal(written.includes('Host file-2'), true)
  assert.equal(written.includes('Host kept'), true)
  assert.equal(configPath.includes('/.ssh/config'), false)
})
