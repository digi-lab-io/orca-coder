import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { assert, test } from 'orca/testing'

import { pluginRootFrom } from './locations'
import { loadOpenPgp, verifyDetachedSignature } from './verify'

const root = pluginRootFrom(import.meta.url)

test('vendored OpenPGP verifies a detached signature and rejects a tampered file', async () => {
  const openpgp = await loadOpenPgp(root)
  if (!openpgp.generateKey || !openpgp.sign) throw new Error('The vendored OpenPGP build is missing sign or generateKey.')
  const generated = (await openpgp.generateKey({
    type: 'ecc',
    curve: 'ed25519',
    userIDs: [{ name: 'Test', email: 'test@example.com' }],
    format: 'object'
  })) as { privateKey: unknown; publicKey: unknown }
  const data = new TextEncoder().encode('coder-binary')
  const signature = await openpgp.sign({
    message: await openpgp.createMessage({ binary: data }),
    signingKeys: generated.privateKey,
    detached: true,
    format: 'armored'
  })
  const check = async (bytes: Uint8Array): Promise<void> => {
    const result = await openpgp.verify({
      message: await openpgp.createMessage({ binary: bytes }),
      signature: await openpgp.readSignature({ armoredSignature: signature }),
      verificationKeys: generated.publicKey,
      config: { allowInsecureVerificationWithReformattedKeys: true }
    })
    await result.signatures[0].verified
  }
  await check(data)
  const tampered = new Uint8Array(data)
  tampered[0] ^= 0xff
  await assert.rejects(() => check(tampered))
  await assert.rejects(() =>
    verifyDetachedSignature({ pluginRoot: root, binary: data, armoredSignature: signature })
  )
})

test('reads the bundled Coder release key', async () => {
  const openpgp = await loadOpenPgp(root)
  const armored = await readFile(join(root, 'keys/coder-release.asc'), 'utf8')
  const keys = await openpgp.readKeys({ armoredKeys: armored })
  const first = keys[0] as { getUserIDs: () => string[] | Promise<string[]> }
  const ids = await first.getUserIDs()
  assert.match(ids.join(' '), /Coder Release Signing Key <security@coder.com>/)
})
