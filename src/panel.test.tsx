import { assert, mockHost, mount, test } from 'orca/testing'

import * as panel from './panel'
import type { DeploymentInfo, OpenResult } from './protocol'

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

const openedResult: OpenResult = {
  hostAlias: 'coder-dev',
  block: [
    'Host coder-dev',
    '  HostName coder-orca.dev.coder.com--ada--dev',
    '  ProxyCommand "/tmp/coder" --global-config "/tmp/cli" ssh --stdio --usage-app=orca --disable-autostart --network-info-dir "/tmp/net" --ssh-host-prefix coder-orca.dev.coder.com-- %h'
  ].join('\n'),
  configPath: '/tmp/ssh-config',
  written: true,
  writeError: null,
  project: { name: 'coder-dev', path: '/home/coder/coder-dev', added: true },
  guide: null
}

const signedIn = { ...signedOut, username: 'ada', signedIn: true }

test('starts with a deployment url and no template action', async () => {
  const host = mockHost({ requests: { 'state.get': { version: '9.9.9', deployments: [] } } })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Coder' })?.type, 'Heading')
  assert.equal(view.find({ label: 'Deployment URL' })?.type, 'Input')
  assert.match(view.find({ type: 'Text' })?.text ?? '', /not in this version/)
  assert.equal(view.find({ text: 'Open login page' }), null)
  assert.equal(view.find({ text: 'orca-coder 9.9.9' })?.props.muted, true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('opens the login page and stores the token as a secret', async () => {
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedOut] }),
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
      'state.get': () => ({ version: '9.9.9', deployments: [signedOut, otherDeployment] })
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

test('one Open in Orca button per workspace, SSH only as a small advanced line', async () => {
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({
        gone: [], workspaces: [
          { id: 'w1', name: 'dev', owner: 'ada', status: 'stopped' },
          { id: 'w2', name: 'old', owner: 'ada', status: 'deleting' }
        ]
      }),
      'workspace.openInOrca': () => openedResult
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.findAll({ text: 'Open in Orca' }).length, 1)
  assert.equal(view.find({ text: /^Register|^Start/ }), null)
  await view.press({ text: 'Open in Orca' })
  assert.deepEqual(view.host.callsOf('plugin.request').at(-1), {
    name: 'workspace.openInOrca',
    input: { safeHost: 'dev.coder.com', workspaceId: 'w1' },
    timeoutMs: 120000
  })
  assert.equal(view.find({ text: 'Added the project coder-dev on coder-dev is in the Orca sidebar.' }) !== null, true)
  assert.match(view.find({ text: /^Advanced:/ })?.text ?? '', /coder-dev/)
  assert.equal(view.find({ type: 'CodeView' }), null)
  assert.equal(view.find({ type: 'Callout' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('says which project it opened when the workspace is already linked in Orca', async () => {
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({ gone: [], workspaces: [{ id: 'w1', name: 'xyz', owner: 'ada', status: 'running' }] }),
      'workspace.openInOrca': () => ({ ...openedResult, project: { name: 'coder-xyz', path: '/home/coder/coder-xyz', added: false } })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Open in Orca' })
  assert.equal(view.find({ text: 'The project coder-xyz on coder-dev is already in the Orca sidebar.' }) !== null, true)
  assert.equal(view.find({ text: 'One step in Orca' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows the host block to save when the SSH config cannot be written', async () => {
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({ gone: [], workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }] }),
      'workspace.openInOrca': () => ({ ...openedResult, written: false, writeError: 'EACCES', project: null })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Open in Orca' })
  const block = view.find({ type: 'CodeView' })
  assert.match(String(block?.props.code), /ssh --stdio --usage-app=orca --disable-autostart/)
  assert.equal(String(block?.props.code).includes('pasted-token'), false)
  assert.match(view.find({ type: 'Callout' })?.text ?? '', /EACCES/)
  assert.equal(view.find({ text: 'Save host block' }) !== null, true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

const step = 'Open Settings → SSH hosts and click Connect next to coder-dev. If coder-dev is not listed, click Restore removed hosts… there first. Then press ⌘N and pick coder-dev under Run on.'

test('shows the connect step, waits, then adds the project by itself', async () => {
  let opens = 0
  let checks = 0
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({ gone: [], workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }] }),
      'workspace.openInOrca': () => {
        opens += 1
        return opens === 1
          ? { ...openedResult, project: null, guide: { aliases: ['coder-dev'], step } }
          : openedResult
      },
      'target.state': () => {
        checks += 1
        return { kind: 'server' as const, step: '' }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Open in Orca' })
  assert.equal(checks, 1)
  assert.equal(opens, 2)
  assert.equal(view.find({ text: step }), null)
  assert.equal(view.find({ text: 'Added the project coder-dev on coder-dev is in the Orca sidebar.' }) !== null, true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('Cancel stops waiting for the connect', async () => {
  panel.WAIT.everyMs = 5
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({ gone: [], workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }] }),
      'workspace.openInOrca': () => ({ ...openedResult, project: null, guide: { aliases: ['coder-dev'], step } }),
      'target.state': () => ({ kind: 'disconnected' as const, step })
    }
  })
  const view = await mount(panel, { host })
  const pressed = view.press({ text: 'Open in Orca' })
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(view.find({ text: step }) !== null, true)
  assert.equal(view.find({ type: 'Terminal' }), null)
  await view.press({ text: 'Cancel' })
  await pressed
  assert.equal(view.find({ text: step }), null)
  assert.equal(view.find({ text: 'Stopped waiting.' }) !== null, true)
  await view.unmount()
  panel.WAIT.everyMs = 3000
})

test('polls while a workspace is deleting or starting, drops deleted ones, and says how to remove the host', async () => {
  panel.WAIT.everyMs = 5
  let lists = 0
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => {
        lists += 1
        return lists === 1
          ? {
              gone: [],
              workspaces: [
                { id: 'w1', name: 'xyz', owner: 'ada', status: 'deleting' },
                { id: 'w2', name: 'xyz-v2', owner: 'ada', status: 'starting' }
              ]
            }
          : { gone: ['coder-xyz'], workspaces: [{ id: 'w2', name: 'xyz-v2', owner: 'ada', status: 'running' }] }
      }
    }
  })
  const view = await mount(panel, { host, visible: true })
  for (let i = 0; i < 100 && view.find({ text: 'xyz' }) !== null; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    await view.rerender()
  }
  assert.equal(lists >= 2, true)
  assert.equal(view.find({ text: 'xyz' }), null)
  assert.equal(view.find({ text: 'xyz-v2' }) !== null, true)
  assert.equal(view.findAll({ text: 'Open in Orca' }).length, 1)
  assert.match(view.find({ text: /coder-xyz is gone/ })?.text ?? '', /SSH entry was removed/)
  assert.equal(view.find({ text: 'Remove from Orca' }) !== null, true)
  const settled = lists
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(lists, settled)
  await view.setVisible(false)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await view.setVisible(true)
  for (let i = 0; i < 50 && lists === settled; i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(lists, settled + 1)
  await view.unmount()
  panel.WAIT.everyMs = 3000
})

test('Remove from Orca runs only on click and shows each step', async () => {
  let removes = 0
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({ gone: ['coder-rm'], workspaces: [] }),
      'host.remove': ({ alias }) => {
        removes += 1
        assert.equal(alias, 'coder-rm')
        return {
          steps: [
            { step: 'Orca server', result: 'skipped' as const, detail: 'none' },
            { step: 'SSH host', result: 'done' as const, detail: '' },
            { step: 'SSH config entry', result: 'skipped' as const, detail: 'none' }
          ]
        }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(removes, 0)
  await view.press({ text: 'Remove from Orca' })
  assert.equal(removes, 1)
  assert.equal(
    view.find({ text: 'coder-rm: Orca server: none · SSH host: removed · SSH config entry: none' }) !== null,
    true
  )
  assert.equal(view.find({ text: /coder-rm is gone/ }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
