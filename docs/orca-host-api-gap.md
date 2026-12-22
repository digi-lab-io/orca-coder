# What Orca's plugin API is missing for a Remote-SSH style open

Checked against Orca 1.4.316, host API 1.10, on 2026-12-22, with the owner's Coder workspace
`xyz`: Orca SSH target `coder-orca.http_localhost_3000--admin--xyz` (now also `coder-xyz`), a
remote Orca server on it, and a project `wrk` at `/home/coder/wrk`.

## What Open in Orca does today

1. Starts the Coder workspace and writes the SSH host block.
2. Looks up the Orca SSH target for the block's `Host` names. The host API has no target
   labels, so it reads Orca's public, read-only `orca host list --json`.
3. If `workspace.list` has a workspace on that target, it opens it with `workspace.open`.
4. Otherwise it opens a terminal running `ssh <alias>`, and the panel says what to click once:
   Settings → SSH → Sync ~/.ssh/config if there is no target, or add a project on the target
   if there is one.

A remote project already works when the person adds it by hand, as the owner did for `wrk`.
The plugin just cannot add it, or find it afterwards.

## What we found

- `workspace.list` and `project.list` returned only local rows (`hostId: local`, or null). The
  `wrk` project at `/home/coder/wrk` was not there. (Its target showed as connected a few
  minutes before; whether it was connected at that exact moment was not checked.) It is a
  project of the remote Orca server that runs over the SSH target ("Remote Orca servers" in
  Settings), and the host API lists only the local runtime's workspaces. So step 3 does not
  find it, and Open in Orca falls back to the terminal.
- `orca repo list` and `orca worktree list` on this machine do not list it either. Their
  `--environment` flag takes only paired Orca servers, not the one Orca runs over an SSH target.
- No host method or `commands.run` action opens the Add project or New project dialog.
- No host method adds an SSH target, adds a folder project on one, or lists targets with their
  names.

## Other paths checked (read-only)

Orca's own UI has the flow: in Create worktree, Run on lists the SSH targets with **Connect**,
**Set project location**, **Add host** and **Manage hosts**. None of it is reachable from a plugin:

1. **CLI `repo` and `project`.** `orca repo add --path <p> [--kind git|folder]` takes only
   `--environment` (paired Orca servers), no `--host` and no SSH target.
   `orca project setup-existing-folder --project <id> --host <host> --path <path>` does take
   `ssh:<target-id>`, but its help says: "SSH targets are set up through the desktop UI because
   the desktop client owns SSH connections." The owner's `wrk` project is not in
   `orca project list` or `orca project setups`, and not in `repo list`, `worktree list` or
   `project setups` with `--environment` pointed at the remote Orca server on `xyz`. That server's
   `orca environment status` says "No worktrees found." Projects on SSH targets live in the
   desktop client only.
2. **CLI SSH commands.** There is no `orca ssh` and no command that connects a target. The only
   SSH ones are `host list` (read), `host rm`, and the `environment …` commands for the managed
   Orca server (`status`, `update`, `stop`, `forget`, …). None adds a target, connects one or
   sets a project location.
3. **Host API.** `commands.run` takes exactly 15 actions: `worktree.history.back`,
   `worktree.history.forward`, `sidebar.left.toggle`, `sidebar.sleepingWorkspaces.toggle`,
   `floatingWorkspace.maximize`, `tab.rename`, `workspace.rename`, `workspace.openBoard`,
   `view.tasks`, and six `sidebar.*.toggle` (right, explorer, search, sourceControl, checks,
   ports). There is no `ui.*` method, and none opens Settings, a dialog or a URL inside Orca.
   `shell.openExternal` opens only http, https and mailto, in the default browser.
4. **`orca://` links.** Orca registers the `orca` scheme. Its link handler takes only bot
   links, bot shares, connector links, access requests, skill shares, plugin installs
   (`orca://plugins`) and `orca://pair`. There is no link for Add host, Connect or Set project
   location, and a plugin could not open an `orca://` link anyway (point 3).

So the plugin cannot connect a target or set a project location. That needs the desktop UI, or
the host methods below.

## Host methods to ask Orca for

1. **List SSH targets with their names**, or a `hostLabel` on `workspace.list` and
   `project.list` rows. Today a plugin can only map a `Host` alias to a `hostId` through the CLI.
2. **Include remote Orca server projects in `workspace.list` and `project.list`.** Mark them
   with their SSH target's `hostId` and let `workspace.open` take their ids. With 1 and 2,
   Open in Orca focuses `wrk` directly.
3. **Set a project location on an SSH target from a plugin** (what Set project location does),
   or open the Add project dialog prefilled, for example
   `ui.openAddProject({ hostId, path? })`, or add a folder project directly,
   `project.addFolder({ hostId, path })`. This is the "new project window" for a workspace that
   has no project yet.
4. **Ensure and connect an SSH target by alias**, for example `ssh.target.ensure({ alias })`
   and `ssh.target.connect({ hostId })`, returning the `hostId`. This is what Settings → SSH → Add Target and Sync ~/.ssh/config do; today there is
   no host method or CLI command for it (`orca host` only lists and removes).

With 1 to 4 the button is: start the workspace → write the SSH block → ensure the target →
open its project if one exists, else open Add project for it.

## Orca source research (2026-12-22)

Read-only, from github.com/stablyai/orca `main` at `1ec0305d` (2026-12-22). Installed:
Orca 1.4.316. Latest release: 1.4.318. `main` is still at host API 1.10
(`src/shared/plugins/workers/plugin-host-api-releases.ts` ends at
`PLUGIN_HOST_API_1_10_SINCE = '1.4.260'`). No upstream issue or PR asks for SSH targets or
remote projects in plugins, and the 1.4.317 and 1.4.318 notes have only SSH fixes.

### What "+ project", then pick the host, does

- A project on an SSH host is a project on **Orca's managed server on that host**, not on the
  `ssh:` target itself. `assertNotSshProjectHost` in
  `src/renderer/src/store/projects/project-host-routing.ts` refuses `ssh:` host ids ("no process
  sets up `ssh:` hosts (managed ones are `runtime:`)") and throws
  `SshProjectHostWithoutServerError`. The managed server shows up as a saved environment, for
  example `881b102e…` for `xyz`, but only while the target is connected (`orca environment list`
  printed it once, and "No saved environments." after the target disconnected).
- **+ project** with that host chosen ends in `addRepoPath` (`src/renderer/src/store/repos/repo-add-actions.ts`).
  For a `runtime:` host this is the runtime RPC **`repo.add`** `{ path, kind }` on that
  environment, through `callRuntimeRpc`.
- **Set project location** (`SetProjectLocationDialog.tsx` → `setupProjectExistingFolder` in
  `src/renderer/src/store/projects/project-host-setup-actions.ts`) ends in the runtime RPC
  **`projectHostSetup.setupExistingFolder`** on the same environment.
- **Connect** is the runtime RPC **`ssh.connect`** `{ targetId }`
  (`src/main/runtime/rpc/methods/ssh/ssh.ts`). It needs the `host-admin` permission, and no CLI
  command wraps it. Next to it are `ssh.listTargetSummaries` (permission `workspace`: id, label,
  connected, managedServer) and `ssh.addTarget`.

### Who can reach those calls

| Call | Plugin host API | Public CLI |
| --- | --- | --- |
| `ssh.connect` | no | no command; the RPC exists but needs `host-admin` |
| `ssh.listTargetSummaries` | no | `orca host list --json` (what the plugin reads today) |
| `repo.add` on the managed server | no | **`orca repo add --environment <env-id> --path /home/coder/<dir> --kind folder`** |
| `projectHostSetup.setupExistingFolder` | no | `orca project setup-existing-folder --host runtime:<env-id> …`; with `--host ssh:<id>` it is refused by design |

So once the owner has connected the target in Orca, its managed server is an environment, and
the public CLI can add the folder project there with the same RPC "+ project" uses. I checked
this only with `--help` and the source. I did not run it, and not against `wrk`. Connecting the
target and focusing the new project still need the desktop: a plugin has no `ssh.connect`, and
`workspace.list` does not list the environment's workspaces, so `workspace.open` cannot reach them.

### Shortest supported route for Open in Orca today

1. Start the Coder workspace and write the SSH block (already done).
2. If `orca host list --json` shows the target **connected** and an `orca server` (environment)
   for it, and that environment has no project at `/home/coder`, run
   `orca repo add --environment <env-id> --path /home/coder --kind folder`. Read with
   `orca repo list --environment <env-id>` first, so an existing project is never added twice.
3. Otherwise, open the ssh terminal and say "Connect `coder-<workspace>` once in Run on".

Step 2 uses only the public CLI and the same RPC as the UI. The owner asked for it, and it is
implemented in `src/orca-hosts.ts` (`findOrcaHost`, `ensureRemoteFolder`, `ensureRemoteProject`).
It creates `$HOME/coder-<workspace>` over SSH with `mkdir -p` and adds or reuses that folder as
the project, so the sidebar shows `coder-<workspace>`. The runtime's `repo.add` and `repo.update`
accept a `displayName`, but the CLI passes it in neither, so the folder name is the only
supported way to name the project. A `--display-name` flag on `orca repo add` would remove the
need for the folder.

### Minimal upstream change

Draft, not compiled: [orca-upstream-ssh-targets.draft.patch](orca-upstream-ssh-targets.draft.patch),
4 files, about 100 lines. It adds two **proposed** worker methods, visible to development plugins
only and outside the frozen minor until promoted:

- `ssh.listTargets()` → `{ targets: { hostId, label, connected, managedServer }[] }`, bound to
  `ssh.listTargetSummaries` (new `src/shared/plugins/workers/plugin-host-api-ssh-targets.ts`,
  new `src/main/plugins/workers/host-api/plugin-host-ssh-targets-binding.ts`, spread into
  `plugin-host-api-worker-actions.ts` and `plugin-host-method-bindings.ts`).
- `ssh.connect({ hostId })` → `{ connected }`, bound to `ssh.connect` through `pluginHostEffect`,
  capability `workspace:write`.

The remaining two, needed for a full VS Code-like open:

- `project.addFolder({ hostId: 'runtime:<env>' | 'ssh:<id>', path })`, routed like `addRepoPath`.
  It needs a renderer action (as `open-folder-workspace` in
  `src/main/plugins/view/plugin-host-renderer-actions.ts`), because only the renderer holds the
  environment connections.
- `workspace.list` rows for managed-server environments, so `workspace.open` can focus them.

### Unsupported last resorts (not implemented)

- **Call the runtime RPC directly** (`ssh.connect`, `repo.add`) over the CLI's socket. Private
  interface, needs `host-admin`, and breaks on any Orca update.
- **UI automation** (`orca computer` clicks on Run on → Connect → + project). Takes over the
  owner's window, breaks when labels or layout change, and needs Accessibility permission.
- **Edit Orca's state files** to add a target or project. Can corrupt state or be lost on the
  next write by a running Orca. Never do this.

### Recommendation

Open an upstream PR based on the draft patch: `ssh.listTargets` and `ssh.connect` as proposed
methods, plus a follow-up for `project.addFolder` and environment rows in `workspace.list`. Until
it lands, use the CLI route above (step 2) once the owner agrees, and the terminal fallback.

## Sync and Connect without a click (2026-12-22)

Checked in the Orca source (`main` 1ec0305d) whether Open in Orca can sync and connect by itself:

- **Sync ~/.ssh/config** is the Electron IPC `ssh:importConfig`
  (`src/main/ipc/ssh/ssh-target-crud-handlers.ts`), not a runtime RPC. Neither the CLI nor a
  plugin can call it. Orca already runs it by itself
  (`src/renderer/src/runtime/hosts/ssh/ssh-config-passive-sync.ts`): at launch, when the Run on
  host menu opens, and in Settings → SSH, at most every 10 s, without re-adding deleted hosts. The
  block Open in Orca writes is picked up then.
- **Connect** is the runtime RPC `ssh.connect { targetId }`
  (`src/main/runtime/rpc/methods/ssh/ssh.ts`), permission `host-admin`. Unstamped calls on the
  local socket count as the owner's CLI and get every permission, so the transport itself would
  allow it. But no CLI command calls it (`orca host` has only `list` and `rm`; `rm` calls
  `ssh.removeTarget`).
- **What Orca gives a plugin:** the worker environment keeps `ORCA_USER_DATA_PATH` "so a worker's
  `orca` CLI reaches this app" (`src/main/plugins/workers/parent-process/plugin-worker-env.ts`).
  So running the public CLI is sanctioned. No token is handed over. To call `ssh.connect` anyway,
  a plugin would have to read the runtime's `authToken` from Orca's metadata file and imitate the
  CLI's private socket framing. That skips the plugin approval model and breaks with any Orca
  change, so it is **not** implemented.

What is implemented: when the target is not connected, Open in Orca tries
`orca host connect --host ssh:<id>`. Today the CLI answers `Unknown command: host connect` and
the plugin falls back to the "connect it once" hint (checked live on `coder-test`). The upstream
change that makes it work is about 40 lines in 3 files:
[orca-upstream-host-connect.draft.patch](orca-upstream-host-connect.draft.patch). It adds
`orca host connect`, next to `orca host rm`, calling the existing `ssh.connect` RPC, the same
call as Connect in the Run on menu. Not compiled, not pushed.

## Guided connect (2026-12-22)

Owner decision: no upstream PR. Open in Orca no longer opens a terminal. When the target is not
ready, it returns one step with the exact host name. The panel then polls the new worker handler
`target.state` (`orca host list --json`) every 3 s, for up to 10 minutes, with **Cancel**, and
finishes the open by itself once the target is connected and its Orca server is listed. It still
tries `orca host connect` first, so it connects by itself if Orca adds that command.

Nothing can open Create workspace or the Run on menu for the person: `commands.run` has no such
action (its 15 actions are history, sidebar toggles, rename, board and tasks), and no host method
or `orca://` link does either. With the terminal gone, the plugin no longer needs the
`workspace:read`, `workspace:write` or `terminal:send` capabilities.
