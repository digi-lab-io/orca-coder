import { defineCheck } from 'orca/testing'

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
  }
})
