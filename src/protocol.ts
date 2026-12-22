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
  /** Set before the first add for a workspace: the default folder and top-level folders to pick from. */
  choose: { alias: string; suggested: string } | null
  /** Set when the chosen folder does not exist: the panel asks before creating it. */
  confirmCreate: string | null
  /** The remembered remote folder (absolute) for this workspace. */
  folder: string | null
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
    'folder.list': {
      input: { alias: string; path: string; hidden: boolean }
      output: { home: string; path: string; entries: { name: string; git: boolean; branch?: string }[]; skipped: number }
    }
    'folder.create': { input: { alias: string; parent: string; name: string }; output: { path: string } }
    'folder.forget': { input: { safeHost: string; workspaceId: string }; output: { ok: true } }
    'workspace.openInOrca': {
      input: { safeHost: string; workspaceId: string; folder?: string; create?: boolean }
      output: OpenResult
    }
  }
  interface PluginPanelEvents {
    'open.progress': { safeHost: string; phase: 'start' | 'download' | 'verify' | 'project' }
  }
}
