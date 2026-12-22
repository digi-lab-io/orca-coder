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
  }
})
