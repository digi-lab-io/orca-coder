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

export type OpenResult = {
  hostAlias: string
  block: string
  configPath: string
  written: boolean
  writeError: string | null
  /** The Orca project for this Coder workspace (`coder-<workspace>`), found or just added. */
  project: { name: string; path: string; added: boolean } | null
  /** Set when the SSH target is not ready in Orca: the one step to do; the panel then waits. */
  guide: { aliases: string[]; step: string } | null
}

export type DeploymentList = {
  deployments: DeploymentInfo[]
  warning: string | null
}

declare module 'orca' {
  interface PluginRequests {
    'state.get': { output: { deployments: DeploymentInfo[]; version: string } }
    'deployment.add': { input: { url: string }; output: { deployments: DeploymentInfo[] } }
    'deployment.remove': { input: { safeHost: string }; output: DeploymentList }
    'session.check': { input: { safeHost: string }; output: { username: string } }
    'session.forget': { input: { safeHost: string }; output: DeploymentList }
    'workspaces.list': { input: { safeHost: string }; output: { workspaces: WorkspaceInfo[]; gone: string[] } }
    'host.remove': {
      input: { alias: string }
      output: { steps: { step: string; result: 'done' | 'skipped' | 'failed'; detail: string }[] }
    }
    'target.state': {
      input: { aliases: string[] }
      output: { kind: 'none' | 'disconnected' | 'no-server' | 'server'; step: string }
    }
    'workspace.openInOrca': {
      input: { safeHost: string; workspaceId: string }
      output: OpenResult
    }
  }
  interface PluginPanelEvents {
    'open.progress': { safeHost: string; phase: 'start' | 'download' | 'verify' | 'project' }
  }
}
