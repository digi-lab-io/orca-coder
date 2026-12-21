import { assert, test } from 'orca/testing'

import { coderJson, fetchManual } from './api'
import { redact } from './errors'

test('redacts a session token', () => {
  assert.equal(redact('token=pasted-token failed', 'pasted-token'), 'token=[redacted] failed')
})

test('redacts a session token that starts after the first 300 error characters', async () => {
  const token = 'pasted-token'
  const body = `${'x'.repeat(295)}${token}-tail`
  const fetchImpl: typeof fetch = async () => new Response(body, { status: 500 })
  await assert.rejects(
    () => coderJson('https://dev.coder.com', '/api/v2/users/me', token, { fetchImpl }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : ''
      return !message.includes(token) && !message.includes(token.slice(0, 5))
    }
  )
})

test('sends the session token only to the deployment origin', async () => {
  const seen: Array<{ url: string; token: string | null }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    seen.push({ url, token: headers.get('Coder-Session-Token') })
    if (url.startsWith('https://dev.coder.com/')) {
      return new Response('', { status: 302, headers: { Location: 'https://releases.coder.com/cli' } })
    }
    return new Response('ok', { status: 200 })
  }
  const response = await fetchManual('https://dev.coder.com/bin/coder-darwin-arm64', {
    origin: 'https://dev.coder.com',
    token: 'pasted-token',
    fetchImpl
  })
  assert.equal(response.status, 200)
  assert.deepEqual(seen, [
    { url: 'https://dev.coder.com/bin/coder-darwin-arm64', token: 'pasted-token' },
    { url: 'https://releases.coder.com/cli', token: null }
  ])
})
