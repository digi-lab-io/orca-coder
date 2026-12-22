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

import { browser, FolderBrowser, go, startBrowsing } from './folder-browser'
export { LIST_CAP } from './folder-browser'
import type { DeploymentInfo, OpenResult, WorkspaceInfo } from './protocol'

const deployments = atom<DeploymentInfo[]>([])
const workspaces = atom<WorkspaceInfo[]>([])
/** Short SSH host names whose Coder workspace is gone; the panel says how to remove the Orca host. */
const goneHosts = atom<string[]>([])
/** Per gone host: what Remove from Orca did, one line per step. */
const removals = atom<Record<string, string>>({})
const url = atom('')
const token = atom('')
const errorText = atom('')
const notice = atom('')
const progress = atom('')
const opened = atom<OpenResult | null>(null)
/** The guided connect step shown while the panel waits for the SSH target in Orca. */
type Waiting = { workspace: WorkspaceInfo; aliases: string[]; step: string }
/** Persisted so a reloaded panel keeps waiting and still finishes the open by itself. */
const waiting = atom<Waiting | null>('coder-remote.waiting', null, { persist: 'plugin' })
/** A chosen folder that does not exist yet: asked before it is created. */
const confirming = atom<{ workspace: WorkspaceInfo; folder: string } | null>(null)
/** The workspace whose project the last open found or added, for "Change folder". */
const lastOpened = atom<WorkspaceInfo | null>(null)
const busy = atom(false)
const version = atom('')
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
  if (listed.gone.length > 0) set(goneHosts, [...new Set([...read(goneHosts), ...listed.gone])])
}

async function load(): Promise<void> {
  const state = await plugin.request('state.get')
  set(version, state.version)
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

/** How often and how long the panel checks whether the person has connected the target. */
export const WAIT = { everyMs: 3000, forMs: 10 * 60 * 1000 }

async function openInOrca(workspace: WorkspaceInfo, choice: { folder?: string; create?: boolean } = {}): Promise<void> {
  const deployment = currentDeployment()
  if (!deployment) return
  let guide: OpenResult['guide'] = null
  let choose = null as OpenResult['choose']
  await run('', async () => {
    set(opened, null)
    set(notice, '')
    set(waiting, null)
    set(browser, null)
    set(confirming, null)
    set(lastOpened, null)
    const result = await plugin.request(
      'workspace.openInOrca',
      { safeHost: deployment.safeHost, workspaceId: workspace.id, ...choice },
      { timeoutMs: 120000 }
    )
    if (result.choose) choose = { ...result.choose }
    if (result.confirmCreate) set(confirming, { workspace, folder: result.confirmCreate })
    if (result.project) set(lastOpened, workspace)
    set(progress, '')
    set(opened, result)
    set(
      workspaces,
      read(workspaces).map((item) => (item.id === workspace.id ? { ...item, status: 'running' } : item))
    )
    guide = result.guide
    if (result.project) {
      set(
        notice,
        `${result.project.added ? 'Added the project' : 'The project'} ${result.project.name} on ${result.hostAlias} ${result.project.added ? 'is' : 'is already'} in the Orca sidebar.`
      )
    }
  })
  set(progress, '')
  if (choose) await startBrowsing(workspace, choose.alias, choose.suggested)
  if (guide) await waitForConnect(workspace, guide)
}

/** Shows the one step, checks the target every few seconds, and finishes the open once it is ready. */
/** Aborts when the panel closes, so no wait loop outlives it. */
let panelSignal: AbortSignal | null = null

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    ;(timer as unknown as { unref?: () => void }).unref?.()
  })
}

async function waitForConnect(workspace: WorkspaceInfo, guide: NonNullable<OpenResult['guide']>): Promise<void> {
  const signal = panelSignal
  set(waiting, { workspace, aliases: guide.aliases, step: guide.step })
  const until = Date.now() + WAIT.forMs
  while (read(waiting)?.workspace.id === workspace.id && !signal?.aborted) {
    try {
      const state = await plugin.request('target.state', { aliases: guide.aliases })
      if (read(waiting)?.workspace.id !== workspace.id) return
      if (state.kind === 'server') {
        set(waiting, null)
        await openInOrca(workspace)
        return
      }
      set(waiting, { workspace, aliases: guide.aliases, step: state.step })
    } catch {
      // A failed check is retried on the next tick.
    }
    if (Date.now() >= until) {
      set(waiting, null)
      set(
        errorText,
        `Stopped waiting for ${guide.aliases[0]}. Open Settings → SSH hosts and click Connect next to ${guide.aliases[0]}. If ${guide.aliases[0]} is not listed, click Restore removed hosts… there first. Then click Open in Orca again.`
      )
      return
    }
    await pause(WAIT.everyMs)
  }
}

async function removeFromOrca(alias: string): Promise<void> {
  await run('', async () => {
    const { steps } = await plugin.request('host.remove', { alias }, { timeoutMs: 120000 })
    const line = steps
      .map((step) => `${step.step}: ${step.result === 'done' ? 'removed' : step.result === 'skipped' ? 'none' : `failed (${step.detail})`}`)
      .join(' · ')
    set(removals, { ...read(removals), [alias]: line })
    if (steps.every((step) => step.result !== 'failed')) set(goneHosts, read(goneHosts).filter((item) => item !== alias))
  })
}

async function changeFolder(workspace: WorkspaceInfo): Promise<void> {
  const deployment = currentDeployment()
  if (!deployment) return
  await run('', async () => {
    await plugin.request('folder.forget', { safeHost: deployment.safeHost, workspaceId: workspace.id })
  })
  await openInOrca(workspace)
}

function cancelWaiting(): void {
  set(waiting, null)
  set(notice, 'Stopped waiting.')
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
  project: 'Adding the project in Orca.'
} as const

/** Coder states that change by themselves; the list is polled until none is left. */
export const TRANSITIONAL = new Set(['pending', 'starting', 'stopping', 'deleting', 'canceling'])

function needsPoll(): boolean {
  return read(workspaces).some((item) => TRANSITIONAL.has(item.status))
}

/** Every few seconds: reload when the panel comes back into view, or while a workspace is in transition. */
function watchList(ctx: PanelContext): void {
  let wasVisible = read(ctx.visible)
  let inFlight = false
  const timer = setInterval(() => {
    const visible = read(ctx.visible)
    const cameBack = visible && !wasVisible
    wasVisible = visible
    const deployment = currentDeployment()
    if (!visible || inFlight || read(busy) || !deployment?.signedIn) return
    if (!cameBack && !needsPoll()) return
    inFlight = true
    void loadWorkspaces(deployment.safeHost)
      .catch(() => undefined)
      .finally(() => {
        inFlight = false
      })
  }, WAIT.everyMs)
  const stop = () => clearInterval(timer)
  ctx.subscriptions.push({ dispose: stop })
  ctx.signal.addEventListener('abort', stop, { once: true })
  // ponytail: Node (tests) has unref; Orca's panel runtime may not, and does not need it.
  ;(timer as unknown as { unref?: () => void }).unref?.()
}

export function setup(ctx: PanelContext): void {
  panelSignal = ctx.signal
  watchList(ctx)
  // A reload while waiting for the connect or browsing folders picks up where it was.
  const pending = read(waiting)
  if (pending) void waitForConnect(pending.workspace, { aliases: pending.aliases, step: pending.step })
  const browsing = read(browser)
  if (browsing) void go(browsing.path, 'stay')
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
        Add a deployment, sign in, and open a workspace as an Orca project. You do not install the Coder CLI.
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
      {read(goneHosts).map((alias) => (
        <Row key={alias} justify="between" align="center" gap="sm">
          <Text muted size="sm">
            {`${alias} is gone: its Coder workspace was deleted, and its SSH entry was removed.`}
          </Text>
          <Button variant="outline" tone="danger" disabled={pending} onPress={() => void removeFromOrca(alias)}>
            Remove from Orca
          </Button>
        </Row>
      ))}
      {Object.entries(read(removals)).map(([alias, line]) => (
        <Text key={`removed-${alias}`} size="sm">
          {`${alias}: ${line}`}
        </Text>
      ))}
      {read(browser) ? (
        <FolderBrowser
          pending={pending}
          onOpen={(folder) => {
            const current = read(browser)
            if (current) void openInOrca(current.workspace, { folder })
          }}
        />
      ) : null}
      {read(confirming) ? (
        <Callout tone="warning" title={`${read(confirming)?.folder} does not exist`}>
          <Stack gap="sm">
            <Text>{`Create ${read(confirming)?.folder} in ${read(confirming)?.workspace.name} and open it?`}</Text>
            <Row gap="xs">
              <Button
                disabled={pending}
                onPress={() => {
                  const current = read(confirming)
                  if (current) void openInOrca(current.workspace, { folder: current.folder, create: true })
                }}
              >
                Create and open
              </Button>
              <Button variant="ghost" disabled={pending} onPress={() => set(confirming, null)}>
                Cancel
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
      {read(lastOpened) && result?.project ? (
        <Row gap="xs" align="center">
          <Text muted size="xs">{`Folder: ${result.project.path}`}</Text>
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onPress={() => {
              const workspace = read(lastOpened)
              if (workspace) void changeFolder(workspace)
            }}
          >
            Change folder
          </Button>
        </Row>
      ) : null}
      {read(waiting) ? (
        <Callout tone="accent" title="One step in Orca">
          <Stack gap="sm">
            <Text>{read(waiting)?.step}</Text>
            <Text muted size="xs">
              Waiting. This continues by itself once it is connected.
            </Text>
            <Button variant="outline" onPress={() => cancelWaiting()}>
              Cancel
            </Button>
          </Stack>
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
      {read(version) ? (
        <Text muted size="xs">
          orca-coder {read(version)}
        </Text>
      ) : null}
    </Stack>
  )
}
