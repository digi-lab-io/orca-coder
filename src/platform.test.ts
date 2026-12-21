import { assert, test } from 'orca/testing'

import { binaryName, sameTriple, versionAtLeast } from './platform'

test('names the CLI the way Coder publishes it', () => {
  assert.equal(binaryName('darwin', 'arm64'), 'coder-darwin-arm64')
  assert.equal(binaryName('linux', 'x64'), 'coder-linux-amd64')
  assert.equal(binaryName('linux', 'arm'), 'coder-linux-armv7')
  assert.equal(binaryName('win32', 'x64'), 'coder-windows-amd64.exe')
})

test('compares numeric Coder versions', () => {
  assert.equal(versionAtLeast('v2.29.0'), true)
  assert.equal(versionAtLeast('v2.28.9'), false)
  assert.equal(versionAtLeast('v2.30.0-dev+abc'), true)
  assert.equal(sameTriple('Coder v2.29.1', 'v2.29.1+build'), true)
  assert.equal(sameTriple('v2.29.1', 'v2.29.2'), false)
})
