export type DeploymentInfo = {
  url: string
  safeHost: string
  username: string
  signedIn: boolean
}

export type WorkspaceInfo = {
  id: string
  name: string
  owner: string
  status: string
}

export type SshRegistration = {
  hostAlias: string
  block: string
  configPath: string
  written: boolean
  writeError: string | null
  steps: string
  hostMethod: string | null
}

export type DeploymentList = {
  deployments: DeploymentInfo[]
  warning: string | null
}

declare module 'orca' {
  interface PluginRequests {
    'state.get': { output: { deployments: DeploymentInfo[] } }
    'deployment.add': { input: { url: string }; output: { deployments: DeploymentInfo[] } }
    'deployment.remove': { input: { safeHost: string }; output: DeploymentList }
    'session.check': { input: { safeHost: string }; output: { username: string } }
    'session.forget': { input: { safeHost: string }; output: DeploymentList }
    'workspaces.list': { input: { safeHost: string }; output: { workspaces: WorkspaceInfo[] } }
    'workspace.start': {
      input: { safeHost: string; workspaceId: string }
      output: { status: string }
    }
    'ssh.register': {
      input: { safeHost: string; workspaceId: string }
      output: SshRegistration
    }
  }
  interface PluginPanelEvents {
    'binary.progress': { safeHost: string; phase: 'download' | 'verify' }
  }
}
