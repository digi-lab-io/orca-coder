import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  signedIn: {
    requests: {
      'state.get': {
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
        workspaces: [{ id: 'w1', name: 'dev', owner: 'ada', status: 'running' }]
      }
    }
  }
})
