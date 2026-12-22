import {
  atom,
  Button,
  Callout,
  CodeView,
  files,
  Heading,
  Input,
  plugin,
  read,
  Row,
  secrets,
  Select,
  set,
  shell,
  Stack,
  Text,
  type PanelContext
} from 'orca'

import type { DeploymentInfo, OpenResult, WorkspaceInfo } from './protocol'

const deployments = atom<DeploymentInfo[]>([])
const workspaces = atom<WorkspaceInfo[]>([])
const url = atom('')
const token = atom('')
const errorText = atom('')
const notice = atom('')
const progress = atom('')
const opened = atom<OpenResult | null>(null)
const busy = atom(false)
const selected = atom('coder-remote.selected', '', { persist: 'plugin' })

function messageOf(error: unknown, secret = ''): string {
  const text = error instanceof Error && error.message ? error.message : 'Something went wrong.'
  return secret ? text.split(secret).join('[redacted]') : text
}

function currentDeployment(): DeploymentInfo | null {
  const safeHost = read(selected)
  return read(deployments).find((item) => item.safeHost === safeHost) ?? null
}

function selectDeployment(safeHost: string): void {
  if (safeHost !== read(selected)) set(token, '')
  set(selected, safeHost)
}

async function loadWorkspaces(safeHost: string): Promise<void> {
  const listed = await plugin.request('workspaces.list', { safeHost }, { timeoutMs: 120000 })
  set(workspaces, listed.workspaces)
}

async function load(): Promise<void> {
  const state = await plugin.request('state.get')
  set(deployments, state.deployments)
  const have = state.deployments.some((item) => item.safeHost === read(selected))
  const next = have ? read(selected) : (state.deployments[0]?.safeHost ?? '')
  selectDeployment(next)
  const deployment = state.deployments.find((item) => item.safeHost === next)
  if (deployment?.signedIn) await loadWorkspaces(deployment.safeHost)
  else set(workspaces, [])
}

async function run(secret: string, action: () => Promise<void>): Promise<void> {
  if (read(busy)) return
  set(busy, true)
  set(errorText, '')
  try {
    await action()
  } catch (error) {
    set(errorText, messageOf(error, secret))
  } finally {
    set(busy, false)
  }
}

async function addDeployment(): Promise<void> {
  const value = read(url).trim()
  await run('', async () => {
    const result = await plugin.request('deployment.add', { url: value })
    set(deployments, result.deployments)
    let origin = value
    try {
      origin = new URL(value).origin
    } catch {
      // The worker already rejected a URL this panel could not parse.
    }
    const added = result.deployments.find((item) => item.url === origin) ?? result.deployments[0]
    if (added) selectDeployment(added.safeHost)
    set(url, '')
    set(workspaces, [])
    set(opened, null)
  })
}

async function openLogin(): Promise<void> {
  const deployment = currentDeployment()
  if (!deployment) return
  await run('', async () => {
    const result = await shell.openExternal(`${deployment.url}/cli-auth`)
    set(notice, result.opened ? 'Paste the session token from the browser.' : 'The login page did not open.')
  })
}

async function saveSession(): Promise<void> {
  const deployment = currentDeployment()
  const value = read(token).trim()
  if (!deployment || !value) return
  await run(value, async () => {
    await secrets.set(`session:${deployment.safeHost}`, value)
    set(token, '')
    await plugin.request('session.check', { safeHost: deployment.safeHost }, { timeoutMs: 120000 })
    await load()
    set(notice, 'Signed in.')
  })
}

async function signOut(): Promise<void> {
  const deployment = currentDeployment()
  if (!deployment) return
  await run('', async () => {
    const result = await plugin.request('session.forget', { safeHost: deployment.safeHost }, { timeoutMs: 120000 })
    set(deployments, result.deployments)
    set(workspaces, [])
    set(opened, null)
    set(notice, result.warning ?? 'Signed out.')
  })
}

async function removeDeployment(): Promise<void> {
  const deployment = currentDeployment()
  if (!deployment) return
  await run('', async () => {
    const result = await plugin.request('deployment.remove', { safeHost: deployment.safeHost })
    set(deployments, result.deployments)
    selectDeployment(result.deployments[0]?.safeHost ?? '')
    set(workspaces, [])
    set(opened, null)
    set(notice, result.warning ?? 'Deployment removed.')
    if (result.deployments[0]?.signedIn) await loadWorkspaces(result.deployments[0].safeHost)
  })
}

async function refresh(): Promise<void> {
  await run('', async () => {
    await load()
  })
}

function canOpen(status: string): boolean {
  return ['running', 'stopped', 'starting', 'pending', 'failed', 'canceled', 'cancelled'].includes(status)
}

async function openInOrca(workspace: WorkspaceInfo): Promise<void> {
  const deployment = currentDeployment()
  if (!deployment) return
  await run('', async () => {
    set(opened, null)
    set(notice, '')
    const result = await plugin.request(
      'workspace.openInOrca',
      { safeHost: deployment.safeHost, workspaceId: workspace.id },
      { timeoutMs: 120000 }
    )
    set(progress, '')
    set(opened, result)
    set(
      workspaces,
      read(workspaces).map((item) => (item.id === workspace.id ? { ...item, status: 'running' } : item))
    )
    set(notice, result.terminalId ? `Opened ${workspace.name} in a terminal.` : '')
  })
  set(progress, '')
}

async function saveBlock(): Promise<void> {
  const current = read(opened)
  if (!current) return
  await run('', async () => {
    const result = await files.saveAs({
      suggestedName: `${current.hostAlias}.conf`,
      mimeType: 'text/plain',
      data: `${current.block}\n`
    })
    set(notice, result.status === 'saved' ? 'Saved the host block.' : 'Save cancelled.')
  })
}

const PROGRESS = {
  start: 'Starting the workspace.',
  download: 'Downloading the Coder CLI.',
  verify: 'Checking the CLI signature.',
  terminal: 'Opening a terminal.'
} as const

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('open.progress', (payload) => {
      set(progress, PROGRESS[payload.phase])
    })
  )
  void load().catch((error: unknown) => set(errorText, messageOf(error)))
}

export default function Panel() {
  const items = read(deployments)
  const deployment = currentDeployment()
  const listed = read(workspaces)
  const pending = read(busy)
  const failure = read(errorText)
  const info = read(notice)
  const downloading = read(progress)
  const result = read(opened)

  return (
    <Stack gap="md">
      <Heading>Coder</Heading>
      <Text muted size="sm">
        Add a deployment, sign in, and open a workspace in an Orca terminal. You do not install the Coder CLI.
        Creating a workspace from a template is not in this version.
      </Text>
      <Input
        label="Deployment URL"
        value={read(url)}
        placeholder="https://coder.example.com"
        disabled={pending}
        onChange={(value) => set(url, value)}
        onSubmit={() => void addDeployment()}
      />
      <Button disabled={pending || read(url).trim() === ''} onPress={() => void addDeployment()}>
        Add deployment
      </Button>
      {items.length > 0 ? (
        <Select
          label="Deployment"
          value={deployment?.safeHost ?? ''}
          options={items.map((item) => ({ value: item.safeHost, label: item.url }))}
          disabled={pending}
          onChange={(value) => {
            selectDeployment(value)
            set(opened, null)
            set(workspaces, [])
            const next = items.find((item) => item.safeHost === value)
            if (next?.signedIn) void run('', () => loadWorkspaces(next.safeHost))
          }}
        />
      ) : null}
      {deployment && !deployment.signedIn ? (
        <Stack gap="sm">
          <Text>Sign in to {deployment.url}. The token is stored as a plugin secret.</Text>
          <Button disabled={pending} onPress={() => void openLogin()}>
            Open login page
          </Button>
          <Input
            label="Session token"
            type="password"
            value={read(token)}
            disabled={pending}
            onChange={(value) => set(token, value)}
            onSubmit={() => void saveSession()}
          />
          <Button disabled={pending || read(token).trim() === ''} onPress={() => void saveSession()}>
            Save session
          </Button>
        </Stack>
      ) : null}
      {deployment?.signedIn ? (
        <Stack gap="sm">
          <Text>Signed in{deployment.username ? ` as ${deployment.username}` : ''}.</Text>
          <Row gap="xs" wrap>
            <Button variant="outline" disabled={pending} onPress={() => void refresh()}>
              Refresh
            </Button>
            <Button variant="ghost" disabled={pending} onPress={() => void signOut()}>
              Sign out
            </Button>
          </Row>
          {listed.length === 0 ? <Text muted>No workspaces yet. Refresh to load them.</Text> : null}
          {listed.map((workspace) => (
            <Row key={workspace.id} justify="between" align="center" gap="sm">
              <Stack gap="none">
                <Text weight="medium">{workspace.name}</Text>
                <Text muted size="xs">
                  {workspace.owner} · {workspace.status}
                </Text>
              </Stack>
              {canOpen(workspace.status) ? (
                <Button disabled={pending} onPress={() => void openInOrca(workspace)}>
                  Open in Orca
                </Button>
              ) : null}
            </Row>
          ))}
        </Stack>
      ) : null}
      {deployment ? (
        <Button variant="ghost" tone="danger" disabled={pending} onPress={() => void removeDeployment()}>
          Remove deployment
        </Button>
      ) : null}
      {downloading ? <Text>{downloading}</Text> : null}
      {info ? <Text>{info}</Text> : null}
      {failure ? (
        <Callout tone="danger" title="Could not finish">
          {failure}
        </Callout>
      ) : null}
      {result?.written ? (
        <Text muted size="xs">
          Advanced: SSH host {result.hostAlias} in {result.configPath}
        </Text>
      ) : null}
      {result && !result.written ? (
        <Stack gap="sm">
          <Callout tone="warning" title="Could not write the SSH config">
            {`${result.configPath}: ${result.writeError ?? 'unknown error'}. Save this host block into that file, then click Open in Orca again.`}
          </Callout>
          <CodeView code={result.block} label="SSH host block" wrap maxHeight="md" />
          <Button disabled={pending} onPress={() => void saveBlock()}>
            Save host block
          </Button>
        </Stack>
      ) : null}
    </Stack>
  )
}
