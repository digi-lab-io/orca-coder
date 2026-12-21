import { assert, test } from 'orca/testing'

import { parseDeployment, toSafeHost } from './url'

test('keeps an https hostname and labels other origins', () => {
  assert.equal(parseDeployment('https://dev.coder.com').safeHost, 'dev.coder.com')
  assert.equal(parseDeployment('https://dev.coder.com/').origin, 'https://dev.coder.com')
  assert.equal(parseDeployment('https://dev.coder.com:8443').safeHost, 'https_dev.coder.com_8443')
  assert.equal(parseDeployment('http://dev.coder.com').safeHost, 'http_dev.coder.com_')
  assert.equal(toSafeHost(new URL('https://my_host.example')), 'https_my_host.example_')
})

test('rejects urls that must not reach an SSH config', () => {
  for (const value of [
    'not a url',
    'javascript:alert(1)',
    'https://user:pass@dev.coder.com',
    'https://dev.coder.com/extra',
    'https://dev.coder.com/?token=1',
    'https://dev.coder.com/#session',
    'https://dev.coder.com/%2e%2e',
    'https://evil..example',
    'https://dev.coder.com/"><script>'
  ]) {
    assert.throws(() => parseDeployment(value), (error: unknown) => {
      const coded = error as { code?: string }
      return coded.code === 'invalid_params'
    })
  }
})

test('rejects Windows device names as folder names', () => {
  assert.throws(() => parseDeployment('https://nul', 'win32'))
  assert.equal(parseDeployment('https://nul', 'linux').safeHost, 'nul')
})
