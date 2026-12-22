# Real-instance test

Run on 2026-12-22 against Coder **v2.40.2+24dc518**. The Coder server ran locally from
[`dev/coder-podman`](../dev/coder-podman/README.md) at http://localhost:3000, on macOS arm64,
podman 6.2.1 (rootless machine), Node 24.13.0, Orca plugin API 1. Plugin: main checkout,
version 0.1.0. All credentials are test-only.

## Result

| Step | How | Result |
| --- | --- | --- |
| Unit tests | `orca plugin test .` | Passed (8 files) |
| Load as dev plugin | `orca plugin dev load . --approve <fingerprint>` | Passed |
| Add deployment | `orca plugin dev request local.coder-remote deployment.add --data '{"url":"http://localhost:3000"}'` | Passed, `safeHost` `http_localhost_3000` |
| Sign in (token check) | `fetchCurrentUser` | Passed, `admin` |
| List workspaces | `fetchWorkspaces` | Passed: `admin/xyz:running`, `admin/test:stopped` |
| Start workspace | `startWorkspace(test)` | Passed, `running` after 18.2 s |
| Download and verify the CLI | `ensureCli` | Passed: download, OpenPGP check with the vendored openpgp.js, CLI `v2.40.2` |
| CLI login | `loginCli` | Passed |
| SSH host block | `hostNames` + `hostBlock` + `writeHostBlock` | Passed, alias `coder-orca.http_localhost_3000--admin--test`, no token in the block |
| Connect | `ssh -F <test config> coder-orca.http_localhost_3000--admin--test 'echo SSH_OK $(hostname) $(whoami)'` | Passed: `SSH_OK test coder` |

No `coder` CLI was installed on the machine (`which coder` found nothing). The plugin used
only the binary it downloaded.

## Open in Orca (live, through Orca)

After the plugin gained **Open in Orca**, the handler ran in the real Orca 1.4.316 (host API
1.10). The plugin was loaded with `orca plugin dev load . --approve <fingerprint>`, with its
new capabilities `workspace:read`, `workspace:write` and `terminal:send`. It used the session
the owner had saved through the panel earlier that day.

| Step | How | Result |
| --- | --- | --- |
| Unit tests | `orca plugin test .` | 32 passed, 0 failed |
| Session | `orca plugin dev request local.coder-remote state.get` | `admin`, signed in |
| Open a stopped workspace | `orca plugin dev request local.coder-remote workspace.openInOrca --data '{"safeHost":"http_localhost_3000","workspaceId":"<test id>"}'` | Returned after 18.8 s: `written: true`, alias `coder-orca.http_localhost_3000--admin--test`, a `terminalId` |
| The terminal | `orca terminal read --terminal <terminalId>` | Ran `ssh coder-orca.http_localhost_3000--admin--test` and showed the prompt `coder@test:~$` |

The terminal opened in the Orca workspace that had focus. This run wrote the real
`~/.ssh/config`. Afterwards the terminal was closed and workspace `test` was stopped again.

## Short Host names (later the same day)

The `Host` name became short (`coder-<workspace>`); `HostName` and `--ssh-host-prefix` kept the
long name. Checked against the real `~/.ssh/config`, which held an old-style block for `test`:

| Step | Result |
| --- | --- |
| `ssh -F <copy> coder-test` with only the `Host` line changed | `SSH_OK test`. The CLI resolves `%h`, which expands to `HostName` |
| `workspace.openInOrca` on `test` | Old block replaced in place: `Host coder-test coder-orca.http_localhost_3000--admin--test`, `HostName` unchanged, still one marked block per workspace |
| The terminal | `ssh coder-test`, prompt `coder@test:~$` |
| `ssh coder-test` and `ssh coder-orca.http_localhost_3000--admin--test` | Both `SSH_OK test`, so a target imported under the long name keeps working |
| `orca host list` | Still shows the imported targets under their old long names until Settings → SSH → Sync ~/.ssh/config is run |

The same run found that `terminal.create` refused the id of a focused workspace that was not a
local one (`selector_not_found`; the owner's two clicks at 07:44 failed this way). The
terminal now goes to a local workspace from `workspace.list`.

## Open in Orca adds or reuses a project (2026-12-22)

With `coder-xyz` connected in Orca, and its Orca server listed by `orca host list`:

| Step | Result |
| --- | --- |
| First click (the owner's) | `orca repo add --environment coder-xyz --path /home/coder --kind folder`; the sidebar shows project `coder` on `coder-xyz` |
| Second click (`workspace.openInOrca` on `xyz`) | `{"project": {"name": "coder", "path": "/home/coder", "added": false}, "terminalId": null}`; `orca repo list --environment coder-xyz` still shows one project |
| `coder-test` not connected | Not run; the panel hint asks to connect it once under Run on |

That run used the home folder. Since then each Coder workspace gets its own folder and project,
`coder-<workspace>` (owner's choice, because Orca names projects after their folder). Checked
without a connected target: Open in Orca on `test` falls back to the terminal with the hint
"connect coder-test once (Create workspace → Run on → Connect)". The add path on `coder-test`
waits for the owner to connect it. The existing project `coder` on `coder-xyz` stays as it is.

## Guided connect (2026-12-22)

`workspace.openInOrca` on `test`, with `coder-test` not connected: no terminal, and
`guide.step` was the connect step. Its wording is now "Open Settings → SSH hosts and click Connect
next to coder-test. If coder-test is not listed, click Restore removed hosts… there first. Then
press ⌘N and pick coder-test under Run on." (labels as in the Orca source; Ctrl+N on Linux and
Windows). `target.state` answered `disconnected` with the same step. The wait-then-add path is
covered by the panel tests; the live run on `coder-test` needs the owner's one Connect click.

## Deleted workspaces and the full flow on xyz-v2 (2026-12-22)

- The owner verified the whole flow from scratch on `xyz-v2`: guided connect, then the project
  `coder-xyz-v2` at `/home/coder/coder-xyz-v2` with host chip `coder-xyz-v2`.
- The owner deleted `test` and `xyz` in Coder. The panel's next list call removed exactly their two
  marked blocks from `~/.ssh/config` after writing `~/.ssh/config.coder-orca.bak`. `diff` shows
  only those two blocks gone and nothing else changed. `coder-xyz-v2` kept its block. Orca hosts
  and projects were not touched.
- `workspaces.list` now returns only `xyz-v2` (running), so the panel shows Open in Orca for it.

## Not tested

- **The Coder panel and its token field.** The worker reads the token from plugin secrets,
  and only the panel writes it there; the Orca CLI cannot set a plugin secret. The panel can
  only be driven (`orca plugin shot --act`) while Orca's window is minimized, and the owner was
  using Orca. So the steps from sign-in on were run by calling the worker's own modules
  (`src/url.ts`, `src/coder.ts`, `src/cli.ts`, `src/ssh-block.ts`, `src/ssh-file.ts`) with
  Node, in the order `src/worker.ts` calls them. In that first run, `session.check`,
  `workspaces.list`, the secrets store and the panel's progress events were not exercised
  through Orca. The later Open in Orca run above went through Orca's own handler,
  `workspace.openInOrca`, but was started with `orca plugin dev request`, not by clicking.
  Side observation, not run by this test: at 08:36 the same day the owner's own session
  registered workspace `xyz` through the panel, and `~/.ssh/config` contains the block
  `coder-orca.http_localhost_3000--admin--xyz`. That suggests the panel path works, but it
  was not checked step by step here.
- The real `~/.ssh/config`. The test wrote to a temp file via `CODER_ORCA_SSH_CONFIG`.
- **Clicking Open in Orca in the panel**, and the panel's "Advanced" line and its fallback
  when the SSH config cannot be written. Those are covered by the panel unit tests only.
- A remote project. Open in Orca gives a shell in an Orca terminal; Orca's plugin API cannot
  add an SSH target or open a folder on one (see [orca-host-api-gap.md](orca-host-api-gap.md)).
- Sign-out, removing a deployment, Linux, Windows, HTTPS deployments.

## Manual panel test (for the owner)

1. Start the instance: `cd dev/coder-podman && podman compose up -d`, then wait for
   `podman compose logs coder-init` to print the token.
2. Load the plugin: `orca plugin dev load .` (approve with the fingerprint it prints).
3. `orca plugin open local.coder-remote`. Add `http://localhost:3000` if it is not listed.
4. Get a test token: `podman compose logs coder-init | tail -1`, or
   `curl -s http://localhost:3000/api/v2/users/login -H 'Content-Type: application/json' -d '{"email":"admin@example.test","password":"TestOnly-Passw0rd!"}'`.
5. Paste it into **Session token** and save. The panel should say you are signed in as `admin`.
6. Click **Open in Orca** next to `test`. It starts the workspace if it is stopped, then opens
   a terminal titled `Coder: test` in your focused Orca workspace, at `coder@test:~$`. The
   panel shows one small "Advanced" line with the SSH host name.
7. Clean up: remove the deployment in the panel (it strips the SSH block and the CLI),
   stop `test` in the Coder UI, then `podman compose down` (see the dev README).

## Reproduce the module run

Two files outside the repo: a resolve hook (the sources import without `.ts`) and the
driver.

`ts-hook.mjs`:

```js
import { registerHooks } from 'node:module'
registerHooks({ resolve(spec, ctx, next) {
  try { return next(spec, ctx) } catch (e) {
    if (spec.startsWith('.') && !spec.endsWith('.ts')) return next(spec + '.ts', ctx)
    throw e
  }
}})
```

`coder-rit.ts`:

```ts
const R = process.env.RIT_REPO!
const { parseDeployment } = await import(`${R}/src/url.ts`)
const coder = await import(`${R}/src/coder.ts`)
const { ensureCli, loginCli } = await import(`${R}/src/cli.ts`)
const { hostNames, hostBlock, proxyCommand } = await import(`${R}/src/ssh-block.ts`)
const { sshConfigPath, writeHostBlock } = await import(`${R}/src/ssh-file.ts`)
const token = process.env.RIT_TOKEN!
const step = (s: string) => console.log(`== ${s}`)

const dep = parseDeployment('http://localhost:3000')
step(`fetchCurrentUser -> ${await coder.fetchCurrentUser(dep.origin, token)}`)
const list = await coder.fetchWorkspaces(dep.origin, token)
step(`fetchWorkspaces -> ${list.map((w: any) => `${w.owner}/${w.name}:${w.status}`).join(', ')}`)
const ws = list.find((w: any) => w.name === 'test')
step(`startWorkspace(test) -> ${await coder.startWorkspace(dep.origin, token, ws.id)}`)
let cur = ws
for (let i = 0; i < 60 && cur.status !== 'running'; i++) {
  await new Promise((r) => setTimeout(r, 5000))
  cur = await coder.fetchWorkspace(dep.origin, token, ws.id)
}
const paths = await ensureCli({ dataDir: process.env.RIT_DATA!, safeHost: dep.safeHost,
  origin: dep.origin, token, pluginRoot: R, onProgress: (p: string) => step(`ensureCli: ${p}`) })
await loginCli({ bin: paths.binaryPath, configDir: paths.configDir, url: dep.origin, token })
const names = hostNames(dep.safeHost, cur.owner, cur.name)
const block = hostBlock({ hostAlias: names.alias, proxy: proxyCommand({ binaryPath: paths.binaryPath,
  configDir: paths.configDir, networkDir: paths.networkDir, hostPrefix: names.prefix }) })
if (block.includes(token)) throw new Error('token leaked into SSH block')
await writeHostBlock(sshConfigPath(), names.alias, block)
step(`writeHostBlock -> ${sshConfigPath()} ${names.alias}`)
```

Run (workspace `test` stopped first):

```sh
TOKEN=$(curl -s http://localhost:3000/api/v2/users/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.test","password":"TestOnly-Passw0rd!"}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["session_token"])')
mkdir -p /tmp/coder-rit/data
RIT_REPO=$PWD RIT_DATA=/tmp/coder-rit/data RIT_TOKEN=$TOKEN CODER_ORCA_SSH_CONFIG=/tmp/coder-rit/ssh_config \
  node --import ./ts-hook.mjs coder-rit.ts
ssh -F /tmp/coder-rit/ssh_config coder-orca.http_localhost_3000--admin--test 'echo SSH_OK'
```

Afterwards, workspace `test` was stopped again.
