import { defineCheck } from 'orca/testing'

const dev = { id: 'w1', name: 'dev', owner: 'ada', status: 'running' }
const devStep =
  'Open Settings → SSH hosts and click Connect next to coder-dev. If coder-dev is not listed, click Restore removed hosts… there first. Then press ⌘N and pick coder-dev under Run on.'
const signedInRequests = {
  'state.get': {
    version: '0.3.1',
    deployments: [{ url: 'https://coder.example.com', safeHost: 'coder.example.com', username: 'ada', signedIn: true }]
  },
  'workspaces.list': {
    gone: [],
    workspaces: [
      dev,
      { id: 'w2', name: 'docs', owner: 'ada', status: 'stopped' },
      { id: 'w3', name: 'ml-train', owner: 'ada', status: 'starting' }
    ]
  }
}

export default defineCheck({
  fresh: {},
  signedIn: {
    requests: {
      'state.get': {
        version: '0.1.1',
        deployments: [
          {
            url: 'https://coder.example.com',
            safeHost: 'coder.example.com',
            username: 'ada',
            signedIn: true
          }
        ]
      },
      'workspaces.list': {
        gone: [], workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }]
      }
    }
  },
  // For catalog screenshots: a signed-in deployment with workspaces in several states and a
  // deleted one whose Orca host can be removed.
  catalog: {
    requests: {
      'state.get': {
        version: '0.3.1',
        deployments: [
          { url: 'https://coder.example.com', safeHost: 'coder.example.com', username: 'ada', signedIn: true }
        ]
      },
      'workspaces.list': {
        gone: ['coder-old-api'],
        workspaces: [
          { id: 'w1', name: 'dev', owner: 'ada', status: 'running' },
          { id: 'w2', name: 'docs', owner: 'ada', status: 'stopped' },
          { id: 'w3', name: 'ml-train', owner: 'ada', status: 'starting' }
        ]
      }
    }
  },
  // The folder browser as it looks inside ~/projects, reached by a persisted browser state.
  folderBrowser: {
    persisted: {
      plugin: {
        'coder-remote.browser': {
          workspace: dev,
          alias: 'coder-dev',
          suggested: '~/coder-dev',
          home: '/home/coder',
          path: '/home/coder/projects',
          entries: [],
          skipped: 0,
          hidden: false,
          filter: '',
          loading: true,
          error: '',
          newName: null,
          advanced: '~/coder-dev',
          back: ['/home/coder'],
          forward: []
        }
      }
    },
    requests: {
      ...signedInRequests,
      'folder.list': {
        home: '/home/coder',
        path: '/home/coder/projects',
        entries: [
          { name: 'api', git: true, branch: 'main' },
          { name: 'billing', git: true, branch: 'feature/invoices' },
          { name: 'web', git: true, branch: 'main' },
          { name: 'data', git: false },
          { name: 'notes', git: false }
        ],
        skipped: 0
      }
    }
  },
  // The one connect step for workspace dev, reached by a persisted waiting state.
  connectGuide: {
    persisted: {
      plugin: {
        'coder-remote.waiting': { workspace: dev, aliases: ['coder-dev'], step: devStep }
      }
    },
    requests: { ...signedInRequests, 'target.state': { kind: 'disconnected', step: devStep } }
  }
})
