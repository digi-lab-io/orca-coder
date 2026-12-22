// The remote folder chooser: a small browser over the plugin's own SSH host. Each level is one
// read-only listing (`folder.list`); the only write is "New folder here", after the person confirms.
import {
  atom,
  Button,
  Callout,
  Collapsible,
  Input,
  plugin,
  read,
  Row,
  set,
  Spinner,
  Stack,
  Switch,
  Text,
  Toolbar
} from 'orca'

import type { WorkspaceInfo } from './protocol'

/** Lists longer than this get a filter box, and show at most this many rows until filtered. */
export const LIST_CAP = 30

type Entry = { name: string; git: boolean; branch?: string }
export type Browser = {
  workspace: WorkspaceInfo
  alias: string
  suggested: string
  home: string
  path: string
  entries: Entry[]
  skipped: number
  hidden: boolean
  filter: string
  loading: boolean
  error: string
  newName: string | null
  advanced: string
  /** Folders visited before and after the current one, like a file manager's Back and Forward. */
  back: string[]
  forward: string[]
}

/** Persisted so a reloaded panel reopens the browser at the same folder, with its history. */
export const browser = atom<Browser | null>('coder-remote.browser', null, { persist: 'plugin' })

function update(patch: Partial<Browser>): void {
  const current = read(browser)
  if (current) set(browser, { ...current, ...patch })
}

/**
 * Loads one level. A slow or failing SSH shows a spinner, then an error line with Retry.
 * `push` records the current folder for Back (a new visit clears Forward); `back`/`forward` move
 * through that history; `stay` reloads without touching it.
 */
export async function go(path: string, how: 'push' | 'back' | 'forward' | 'stay' = 'push'): Promise<void> {
  const current = read(browser)
  if (!current) return
  const from = current.path
  const history =
    how === 'push' && current.home && path !== from
      ? { back: [...current.back, from], forward: [] }
      : how === 'back'
        ? { back: current.back.slice(0, -1), forward: [from, ...current.forward] }
        : how === 'forward'
          ? { back: [...current.back, from], forward: current.forward.slice(1) }
          : {}
  update({ loading: true, error: '', filter: '', newName: null, ...history })
  try {
    const listing = await plugin.request(
      'folder.list',
      { alias: current.alias, path, hidden: current.hidden },
      { timeoutMs: 60000 }
    )
    if (read(browser)?.workspace.id !== current.workspace.id) return
    update({ ...listing, loading: false })
  } catch (error) {
    update({ loading: false, error: error instanceof Error && error.message ? error.message : `Could not list ${path}.` })
  }
}

export function startBrowsing(workspace: WorkspaceInfo, alias: string, suggested: string): Promise<void> {
  set(browser, {
    workspace,
    alias,
    suggested,
    home: '',
    path: '~',
    entries: [],
    skipped: 0,
    hidden: false,
    filter: '',
    loading: true,
    error: '',
    newName: null,
    advanced: suggested,
    back: [],
    forward: []
  })
  return go('~', 'stay')
}

/** `/home/coder/wrk/x` under home `/home/coder` → `~`, `wrk`, `x` with the path each one opens. */
export function crumbs(home: string, path: string): { label: string; path: string }[] {
  if (home && (path === home || path.startsWith(`${home}/`))) {
    const parts = path.slice(home.length).split('/').filter(Boolean)
    return [{ label: '~', path: home }, ...parts.map((part, i) => ({ label: part, path: `${home}/${parts.slice(0, i + 1).join('/')}` }))]
  }
  const parts = path.split('/').filter(Boolean)
  return [{ label: '/', path: '/' }, ...parts.map((part, i) => ({ label: part, path: `/${parts.slice(0, i + 1).join('/')}` }))]
}

/** `/home/coder/wrk` → `~/wrk`, the way the person thinks of it. */
export function shortPath(home: string, path: string): string {
  if (home && path === home) return '~'
  if (home && path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`
  return path
}

function back(): void {
  const current = read(browser)
  const target = current?.back.at(-1)
  if (target) void go(target, 'back')
}

function forward(): void {
  const target = read(browser)?.forward[0]
  if (target) void go(target, 'forward')
}

function parentOf(path: string): string | null {
  if (path === '/' || !path.startsWith('/')) return null
  const up = path.slice(0, path.lastIndexOf('/'))
  return up === '' ? '/' : up
}

async function createHere(): Promise<void> {
  const current = read(browser)
  const name = current?.newName?.trim()
  if (!current || !name) return
  update({ loading: true, error: '' })
  try {
    const { path } = await plugin.request('folder.create', { alias: current.alias, parent: current.path, name })
    await go(path)
  } catch (error) {
    update({ loading: false, error: error instanceof Error && error.message ? error.message : `Could not create ${name}.` })
  }
}

/** The one Open control: the same text button for the current folder and every row. The kit's
 *  Button has no accessible-label prop, so the folder it opens is its tooltip (hover and focus). */
function OpenButton({ label, disabled, onPress }: { label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Button variant="outline" size="sm" tooltip={label} disabled={disabled} onPress={onPress}>
      Open
    </Button>
  )
}

/** The browser. `onOpen` gets the folder to open (absolute, or the typed path from Advanced). */
export function FolderBrowser({ pending, onOpen }: { pending: boolean; onOpen: (folder: string) => void }) {
  const state = read(browser)
  if (!state) return null
  const busy = pending || state.loading
  const needle = state.filter.trim().toLowerCase()
  const matching = needle ? state.entries.filter((entry) => entry.name.toLowerCase().includes(needle)) : state.entries
  const shown = matching.slice(0, LIST_CAP)
  const up = parentOf(state.path)

  return (
    <Callout tone="accent" title={`Folder for ${state.workspace.name}`}>
      <Stack gap="sm">
        <Text muted size="xs">
          Orca names the project after the folder's last part, so ~/myrepo becomes the project myrepo.
        </Text>
        <Row gap="xs" wrap>
          <Button disabled={busy} onPress={() => onOpen(state.suggested)}>
            {`Open ${state.suggested} (default)`}
          </Button>
        </Row>
        {state.home ? (
          <Row gap="sm" align="center" justify="between" wrap>
            <Stack gap="none">
              <Text muted size="xs">Folder to open</Text>
              <Text weight="medium">{shortPath(state.home, state.path)}</Text>
            </Stack>
            <OpenButton label={`Open ${shortPath(state.home, state.path)}`} disabled={busy} onPress={() => onOpen(state.path)} />
          </Row>
        ) : null}
        {state.home ? (
          <Toolbar label="Folder navigation" gap="xs">
            <Button variant="ghost" size="sm" disabled={busy || state.back.length === 0} onPress={back}>
              ‹ Back
            </Button>
            <Button variant="ghost" size="sm" disabled={busy || state.forward.length === 0} onPress={forward}>
              Forward ›
            </Button>
            {crumbs(state.home, state.path).map((crumb, index, all) => (
              <Button
                key={crumb.path}
                variant={index === all.length - 1 ? 'outline' : 'ghost'}
                size="sm"
                disabled={busy || index === all.length - 1}
                onPress={() => void go(crumb.path)}
              >
                {crumb.label}
              </Button>
            ))}
          </Toolbar>
        ) : null}
        <Switch
          label="Show hidden folders"
          checked={state.hidden}
          disabled={busy}
          onChange={(checked) => {
            update({ hidden: checked })
            void go(state.path, 'stay')
          }}
        />
        {state.entries.length > LIST_CAP ? (
          <Input
            label="Filter folders"
            value={state.filter}
            disabled={busy}
            onChange={(value) => update({ filter: value })}
          />
        ) : null}
        {state.loading ? <Spinner label="Loading folders" /> : null}
        {state.error ? (
          <Row gap="xs" align="center" wrap>
            <Text>{state.error}</Text>
            <Button variant="outline" size="sm" disabled={pending} onPress={() => void go(state.path || '~', 'stay')}>
              Retry
            </Button>
          </Row>
        ) : null}
        {!state.loading && !state.error ? (
          <Stack gap="none">
            {up ? (
              <Button variant="ghost" disabled={busy} onPress={() => void go(up)}>
                .. (up)
              </Button>
            ) : null}
            {shown.map((entry) => {
              const path = `${state.path === '/' ? '' : state.path}/${entry.name}`
              const git = entry.git ? `  ⎇ ${entry.branch ?? 'git'}` : ''
              return (
                <Row key={entry.name} justify="between" align="center" gap="xs">
                  <Button variant="ghost" disabled={busy} onPress={() => void go(path)}>
                    {`${entry.name}${git}  ›`}
                  </Button>
                  <OpenButton label={`Open ${entry.name}`} disabled={busy} onPress={() => onOpen(path)} />
                </Row>
              )
            })}
          </Stack>
        ) : null}
        {!state.loading && matching.length > shown.length ? (
          <Text muted size="xs">{`${matching.length - shown.length} more; type in the filter to narrow the list.`}</Text>
        ) : null}
        {!state.loading && !state.error && state.entries.length === 0 ? (
          <Text muted size="sm">No subfolders here.</Text>
        ) : null}
        {state.skipped > 0 ? (
          <Text muted size="xs">{`${state.skipped} folders with spaces or other characters are not shown.`}</Text>
        ) : null}
        {state.newName === null ? (
          <Row gap="xs" wrap>
            <Button variant="outline" disabled={busy || !state.home} onPress={() => update({ newName: '' })}>
              New folder here
            </Button>
            <Button variant="ghost" disabled={pending} onPress={() => set(browser, null)}>
              Cancel
            </Button>
          </Row>
        ) : (
          <Stack gap="xs">
            <Input
              label={`New folder in ${state.path}`}
              value={state.newName}
              disabled={busy}
              onChange={(value) => update({ newName: value })}
              onSubmit={() => void createHere()}
            />
            <Row gap="xs">
              <Button disabled={busy || !state.newName.trim()} onPress={() => void createHere()}>
                Create folder
              </Button>
              <Button variant="ghost" disabled={busy} onPress={() => update({ newName: null })}>
                Cancel
              </Button>
            </Row>
          </Stack>
        )}
        <Collapsible title="Type a path instead">
          <Stack gap="xs">
            <Input
              label="Remote folder"
              value={state.advanced}
              disabled={busy}
              onChange={(value) => update({ advanced: value })}
              onSubmit={() => onOpen(state.advanced)}
            />
            <Button variant="outline" disabled={busy} onPress={() => onOpen(state.advanced)}>
              Open typed path
            </Button>
          </Stack>
        </Collapsible>
      </Stack>
    </Callout>
  )
}
