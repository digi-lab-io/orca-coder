import { readFile } from 'node:fs/promises'

import { assert, test } from 'orca/testing'

import { USER_AGENT } from './api'
import { manifestVersion, VERSION } from './version'

test('the version and the User-Agent come from orca-plugin.json', async () => {
  const manifest = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url).pathname, 'utf8')) as {
    version: string
  }
  assert.equal(VERSION, manifest.version)
  assert.equal(USER_AGENT, `orca-coder-remote/${manifest.version}`)
  assert.equal(manifestVersion('/nonexistent'), 'unknown')
})
