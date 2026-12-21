import { assert, mockHost, mount, test } from 'orca/testing'

import * as panel from './panel'
import type { DeploymentInfo, SshRegistration } from './protocol'

const signedOut: DeploymentInfo = {
  url: 'https://dev.coder.com',
  safeHost: 'dev.coder.com',
  username: '',
  signedIn: false
}

const otherDeployment: DeploymentInfo = {
  url: 'https://other.coder.com',
  safeHost: 'other.coder.com',
  username: '',
  signedIn: false
}

const registered: SshRegistration = {
  hostAlias: 'coder-orca.dev.coder.com--ada--dev',
  block: [
    'Host coder-orca.dev.coder.com--ada--dev',
    '  ProxyCommand "/tmp/coder" --global-config "/tmp/cli" ssh --stdio --usage-app=orca --disable-autostart --network-info-dir "/tmp/net" --ssh-host-prefix coder-orca.dev.coder.com-- %h'
  ].join('\n'),
  configPath: '/tmp/ssh-config',
  written: true,
  writeError: null,
  steps:
    'Open Settings → SSH and click Sync ~/.ssh/config (or Add all). If the host is still missing, click Add Target, open the OpenSSH config picker, choose coder-orca.dev.coder.com--ada--dev, then click Save.',
  hostMethod: null
}

test('starts with a deployment url and no template action', async () => {
  const host = mockHost({ requests: { 'state.get': { deployments: [] } } })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Coder' })?.type, 'Heading')
  assert.equal(view.find({ label: 'Deployment URL' })?.type, 'Input')
  assert.match(view.find({ type: 'Text' })?.text ?? '', /not in this version/)
  assert.equal(view.find({ text: 'Open login page' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('opens the login page and stores the token as a secret', async () => {
  const host = mockHost({
    requests: {
      'state.get': () => ({ deployments: [signedOut] }),
      'session.check': () => ({ username: 'ada' })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Open login page' })
  assert.deepEqual(view.host.callsOf('shell.openExternal'), [{ url: 'https://dev.coder.com/cli-auth' }])

  await view.type({ label: 'Session token' }, 'pasted-token', { replace: true })
  await view.press({ text: 'Save session' })
  assert.equal(view.host.data().secrets['session:dev.coder.com'], 'pasted-token')
  assert.equal(view.valueOf({ label: 'Session token' }), '')
  assert.equal(view.find({ text: /Signed in/ }) !== null, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('clears the token when another deployment is selected', async () => {
  const host = mockHost({
    requests: {
      'state.get': () => ({ deployments: [signedOut, otherDeployment] })
    }
  })
  const view = await mount(panel, { host })
  await view.type({ label: 'Session token' }, 'pasted-token', { replace: true })
  await view.select({ label: 'Deployment' }, 'other.coder.com')
  assert.equal(view.valueOf({ label: 'Session token' }), '')
  assert.equal(view.host.data().secrets['session:other.coder.com'], undefined)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the SSH host block and the Settings clicks', async () => {
  const host = mockHost({
    requests: {
      'state.get': () => ({
        deployments: [{ ...signedOut, username: 'ada', signedIn: true }]
      }),
      'workspaces.list': () => ({
        workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }]
      }),
      'ssh.register': () => registered
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'dev' }) !== null, true)
  await view.press({ text: 'Register dev' })
  const block = view.find({ type: 'CodeView' })
  assert.match(String(block?.props.code), /Host coder-orca\.dev\.coder\.com--ada--dev/)
  assert.match(String(block?.props.code), /ssh --stdio --usage-app=orca --disable-autostart/)
  assert.equal(String(block?.props.code).includes('*'), false)
  assert.equal(String(block?.props.code).includes('pasted-token'), false)
  assert.match(view.find({ type: 'Callout' })?.text ?? '', /Settings → SSH/)
  assert.match(view.find({ type: 'Callout' })?.text ?? '', /Sync ~\/\.ssh\/config/)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
