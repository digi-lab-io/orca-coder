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
  guide: null,
  choose: null,
  confirmCreate: null,
  folder: '/home/coder/coder-dev'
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

function browsingHost(asked: unknown[], extra: Record<string, unknown> = {}) {
  const tree: Record<string, { name: string; git: boolean; branch?: string }[]> = {
    '/home/coder': [
      { name: 'myrepo', git: true, branch: 'main' },
      { name: 'wrk', git: false }
    ],
    '/home/coder/wrk': [{ name: 'api', git: true }],
    '/home/coder/wrk/api': []
  }
  const lists: unknown[] = []
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({ gone: [], workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }] }),
      'folder.list': (input) => {
        lists.push(input)
        const path = input.path === '~' ? '/home/coder' : input.path
        if (path === '/root') throw new Error('Permission denied: /root')
        const entries = tree[path] ?? []
        return {
          home: '/home/coder',
          path,
          entries: input.hidden ? [{ name: '.config', git: false }, ...entries] : entries,
          skipped: 0
        }
      },
      'folder.create': (input) => ({ path: `${input.parent}/${input.name}` }),
      'workspace.openInOrca': (input) => {
        asked.push(input)
        if (input.folder === undefined) {
          return { ...openedResult, project: null, folder: null, choose: { alias: 'coder-dev', suggested: '~/coder-dev' } }
        }
        const name = input.folder.split('/').pop() ?? ''
        return { ...openedResult, folder: input.folder, project: { name, path: input.folder, added: true } }
      },
      ...extra
    }
  })
  return { host, lists }
}

test('goes into folders, back and forward, and opens the current or a listed folder', async () => {
  const asked: unknown[] = []
  const { host, lists } = browsingHost(asked)
  const view = await mount(panel, { host })
  await view.press({ text: 'Open in Orca' })
  assert.equal(view.find({ text: 'Open ~/coder-dev (default)' }) !== null, true)
  assert.equal(view.find({ text: 'Folder to open' }) !== null, true)
  assert.equal(view.find({ text: '~' }) !== null, true)
  assert.equal(view.find({ text: 'myrepo  ⎇ main  ›' }) !== null, true)
  assert.match(view.find({ text: /Orca names the project after/ })?.text ?? '', /~\/myrepo becomes the project myrepo/)

  await view.press({ text: 'wrk  ›' })
  assert.deepEqual(lists.at(-1), { alias: 'coder-dev', path: '/home/coder/wrk', hidden: false })
  assert.equal(view.find({ text: '~/wrk' }) !== null, true)
  await view.press({ text: /^api / })
  assert.equal(view.find({ text: 'No subfolders here.' }) !== null, true)
  await view.press({ text: '.. (up)' })
  await view.press({ text: '‹ Back' })
  assert.deepEqual(lists.at(-1), { alias: 'coder-dev', path: '/home/coder/wrk/api', hidden: false })
  await view.press({ text: '‹ Back' })
  await view.press({ text: '‹ Back' })
  assert.deepEqual(lists.at(-1), { alias: 'coder-dev', path: '/home/coder', hidden: false })
  await view.press({ text: 'Forward ›' })
  assert.deepEqual(lists.at(-1), { alias: 'coder-dev', path: '/home/coder/wrk', hidden: false })
  await view.press({ text: '~' })
  assert.deepEqual(lists.at(-1), { alias: 'coder-dev', path: '/home/coder', hidden: false })

  await view.toggle({ label: 'Show hidden folders' })
  assert.deepEqual(lists.at(-1), { alias: 'coder-dev', path: '/home/coder', hidden: true })
  assert.equal(view.find({ text: '.config  ›' }) !== null, true)

  const opens = view.findAll({ text: 'Open' })
  assert.deepEqual(
    opens.map((button) => [button.type, button.props.variant, button.props.size, button.props.tooltip]),
    [
      ['Button', 'outline', 'sm', 'Open ~'],
      ['Button', 'outline', 'sm', 'Open .config'],
      ['Button', 'outline', 'sm', 'Open myrepo'],
      ['Button', 'outline', 'sm', 'Open wrk']
    ]
  )
  assert.equal(view.findAll({ type: 'IconButton' }).length, 0)
  await view.press(opens[2])
  assert.deepEqual(asked.at(-1), { safeHost: 'dev.coder.com', workspaceId: 'w1', folder: '/home/coder/myrepo' })
  assert.equal(view.find({ text: 'Added the project myrepo on coder-dev is in the Orca sidebar.' }) !== null, true)
  assert.equal(view.find({ text: 'Folder to open' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('the Open next to Folder to open uses the path shown there', async () => {
  const asked: unknown[] = []
  const { host } = browsingHost(asked)
  const view = await mount(panel, { host })
  await view.press({ text: 'Open in Orca' })
  await view.press({ text: 'wrk  ›' })
  const current = view.findAll({ text: 'Open' })[0]
  assert.equal(current.props.tooltip, 'Open ~/wrk')
  await view.press(current)
  assert.deepEqual(asked.at(-1), { safeHost: 'dev.coder.com', workspaceId: 'w1', folder: '/home/coder/wrk' })
  await view.unmount()
})

test('default button, new folder only on confirm, and Retry after an error', async () => {
  const asked: unknown[] = []
  const created: unknown[] = []
  const { host } = browsingHost(asked, {
    'folder.create': (input: { parent: string; name: string }) => {
      created.push(input)
      return { path: `${input.parent}/${input.name}` }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Open in Orca' })
  await view.press({ text: 'New folder here' })
  await view.type({ label: 'New folder in /home/coder' }, 'fresh', { replace: true })
  assert.equal(created.length, 0)
  await view.press({ text: 'Cancel' })
  assert.equal(created.length, 0)
  await view.press({ text: 'New folder here' })
  await view.type({ label: 'New folder in /home/coder' }, 'fresh', { replace: true })
  await view.press({ text: 'Create folder' })
  assert.deepEqual(created, [{ alias: 'coder-dev', parent: '/home/coder', name: 'fresh' }])

  await view.press({ text: 'Open ~/coder-dev (default)' })
  assert.deepEqual(asked.at(-1), { safeHost: 'dev.coder.com', workspaceId: 'w1', folder: '~/coder-dev' })
  await view.unmount()

  let fail = true
  const flaky = browsingHost([], {
    'folder.list': () => {
      if (fail) throw new Error('Could not list ~ over SSH.')
      return { home: '/home/coder', path: '/home/coder', entries: [{ name: 'wrk', git: false }], skipped: 0 }
    }
  })
  const again = await mount(panel, { host: flaky.host })
  await again.press({ text: 'Open in Orca' })
  assert.equal(again.find({ text: 'Could not list ~ over SSH.' }) !== null, true)
  fail = false
  await again.press({ text: 'Retry' })
  assert.equal(again.find({ text: 'wrk  ›' }) !== null, true)
  await again.unmount()
})

test('a long folder list gets a filter box and a cap', async () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ name: `dir${String(i).padStart(2, '0')}`, git: false }))
  const { host } = browsingHost([], {
    'folder.list': () => ({ home: '/home/coder', path: '/home/coder', entries: many, skipped: 0 })
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Open in Orca' })
  assert.equal(panel.LIST_CAP, 30)
  assert.equal(view.find({ text: 'dir29  ›' }) !== null, true)
  assert.equal(view.find({ text: 'dir30  ›' }), null)
  assert.equal(view.find({ text: '15 more; type in the filter to narrow the list.' }) !== null, true)
  await view.type({ label: 'Filter folders' }, 'dir4', { replace: true })
  assert.equal(view.find({ text: 'dir44  ›' }) !== null, true)
  assert.equal(view.find({ text: 'dir00  ›' }), null)
  await view.unmount()
})

test('Change folder forgets the remembered folder and asks again', async () => {
  let forgot = 0
  let remembered = true
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({ gone: [], workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }] }),
      'folder.list': () => ({ home: '/home/coder', path: '/home/coder', entries: [], skipped: 0 }),
      'folder.forget': () => {
        forgot += 1
        remembered = false
        return { ok: true as const }
      },
      'workspace.openInOrca': () =>
        remembered
          ? openedResult
          : { ...openedResult, project: null, folder: null, choose: { alias: 'coder-dev', suggested: '~/coder-dev' } }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'Open in Orca' })
  assert.equal(view.find({ text: 'Folder: /home/coder/coder-dev' }) !== null, true)
  await view.press({ text: 'Change folder' })
  assert.equal(forgot, 1)
  assert.equal(view.find({ text: 'Open ~/coder-dev (default)' }) !== null, true)
  await view.unmount()
})

test('a reloaded panel resumes waiting for the connect and reopens the folder browser', async () => {
  const step = 'Open Settings → SSH hosts and click Connect next to coder-dev.'
  const listed: unknown[] = []
  const host = mockHost({
    requests: {
      'state.get': () => ({ version: '9.9.9', deployments: [signedIn] }),
      'workspaces.list': () => ({ gone: [], workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }] }),
      'target.state': () => ({ kind: 'disconnected' as const, step }),
      'folder.list': (input) => {
        listed.push(input)
        return { home: '/home/coder', path: '/home/coder/projects', entries: [{ name: 'api', git: true, branch: 'main' }], skipped: 0 }
      }
    }
  })
  const dev = { id: 'w1', name: 'dev', owner: 'ada', status: 'running' }
  const view = await mount(panel, {
    host,
    persisted: {
      plugin: {
        'coder-remote.waiting': { workspace: dev, aliases: ['coder-dev'], step },
        'coder-remote.browser': {
          workspace: dev, alias: 'coder-dev', suggested: '~/coder-dev', home: '/home/coder', path: '/home/coder/projects',
          entries: [], skipped: 0, hidden: false, filter: '', loading: true, error: '', newName: null,
          advanced: '~/coder-dev', back: ['/home/coder'], forward: []
        }
      }
    }
  })
  for (let i = 0; i < 50 && view.find({ text: 'api  ⎇ main  ›' }) === null; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    await view.rerender()
  }
  assert.equal(view.find({ text: step }) !== null, true)
  assert.deepEqual(listed[0], { alias: 'coder-dev', path: '/home/coder/projects', hidden: false })
  assert.equal(view.find({ text: '~/projects' }) !== null, true)
  assert.equal(view.find({ text: '‹ Back' })?.props.disabled, false)
  await view.press({ text: 'Cancel' })
  await view.unmount()
})
